# Building WeightForge: Local Embedding Inference in Rust, from Numerical Correctness to Bounded Concurrency

A local embedding endpoint looks deceptively simple: accept text, run a model, return a vector. The interesting engineering starts when that endpoint has to produce the *right* vector, fit within a laptop's memory, remain responsive under load, and explain what its performance numbers actually mean.

WeightForge is my exploration of those problems: a native Rust CLI and HTTP service for running an open-weight embedding model locally. Its first implementation runs **Qwen3-Embedding-0.6B** on CPU using Candle. Python and PyTorch are used for development-time reference checks, not for production inference.

This post describes the local prototype and measurements from my own machine, including a later CPU-batching and Apple Metal experiment. It is not a claim that the runtime is production-proven or faster than established inference engines. The implementation and benchmark artifacts discussed here were local, uncommitted work at the time of writing.

## What I wanted to learn

I already had a RAG system, but an embedding API can hide decisions that matter downstream: tokenization, pooling, numerical precision, model lifecycle, and concurrency. I wanted to understand those boundaries by building a small runtime rather than treating embeddings as an opaque network call.

The first milestone deliberately has a narrow scope:

- One model family: Qwen3-Embedding-0.6B.
- Rust, Candle, and CPU inference; no GPU backend or quantization.
- A CLI and a loopback-only HTTP service.
- One unpadded forward pass per input, with optional sequential batches.
- Explicit resource limits and backpressure.
- Numerical comparison against the official Transformers recipe.

The narrow scope makes the correctness and performance claims testable. The service does not yet claim OpenAI API compatibility, and it is not a general-purpose model server.

## From text to an embedding

The request path separates persistent model state from work that belongs to a particular input:

```mermaid
flowchart LR
    A[Text request] --> B[Validate size and acquire job permit]
    B --> C[Tokenize and check token budgets]
    C --> D[Create fresh inference cache]
    W[Shared model weights] --> D
    D --> E[Qwen3 causal forward pass]
    E --> F[Pool final token]
    F --> G[L2 normalize]
    G --> H[Return embedding]
```

At startup, the service loads a pinned model snapshot, validates the supported configuration, and constructs the Candle model. The downloaded checkpoint contains BF16 weights; the current CPU path converts them to F32. A downloader records model provenance and verifies the snapshot's available hashes.

For each text, the official tokenizer runs with its postprocessor enabled. It appends the end-of-text token; the runtime does not append a second one or silently insert a query instruction. After the transformer produces its hidden states, WeightForge takes the final sequence position and L2-normalizes the resulting 1,024-dimensional vector.

That final position matters. The model's pad-token ID is also the end-of-text ID. Filtering token IDs to find a non-padding token could remove the very token whose hidden state should be pooled. WeightForge avoids that ambiguity by processing one unpadded sequence at a time and selecting the last position.

The model is loaded once, but mutable inference state is not shared between requests. Each forward clones an unused model template: immutable tensor storage is shared, while its KV cache starts empty. This addresses a subtle correctness risk: reusing a mutable cache across independent embedding requests can leak positions or state between inputs.

## Correctness before optimization

A vector with the right length is not necessarily the right embedding. Tokenization, special-token handling, pooling, precision, and model configuration can all produce plausible-looking but incompatible vectors.

I compared the Rust path against the model's Transformers `AutoTokenizer` / `AutoModel` recipe on the same pinned snapshot, using F32 CPU inference, unpadded inputs, final-token pooling, and L2 normalization. The checks require:

1. Exact token-ID agreement.
2. Exactly 1,024 vector elements and a norm within `1e-6` of one.
3. Maximum absolute component error at most `1e-4`.
4. Cosine agreement of at least `0.99999`.

The initial reference run covered eight inputs, including Unicode and a literal special token. A later profiling validation covered twelve cases, including tokenizer-confirmed inputs up to 512 tokens. In that later run, the worst component difference was approximately **1.04 × 10⁻⁶**, and token IDs matched exactly across the tested cases.

I also checked that a weather sentence was more similar to a related sunny sentence than to an unrelated stadium sentence. That is a useful smoke test for semantic ordering, **not** a retrieval-quality benchmark. Agreement on a finite set of examples also does not prove equivalence across all inputs or other precision modes.

## Finding the memory peak

A 0.6B model sounds small until the storage and runtime representations are accounted for. The checkpoint weights occupy about **1.11 GiB** on disk; F32 weight payload alone is roughly **2.22 GiB**, before tokenizer state, temporary conversion buffers, activations, caches, and allocator overhead.

On an Apple M3 Mac with 16 GiB unified memory, I profiled model loading and inference on CPU. The useful observation was that loading temporarily held more than one representation of the weights. I changed the loader to convert and release source tensors one at a time, reducing the overlap without changing the inference algorithm.

| Measured quantity | Before | After |
| --- | ---: | ---: |
| Peak loading physical footprint | 3.952 GiB | 3.039 GiB |
| Peak footprint across loading and measured inference | 3.952 GiB | 3.105 GiB |

The loading peak fell by **23.1%** in that comparison. That is a memory result, not a speedup claim. Warm median inference latency varied by roughly -0.7% to +1.5% across the tested token lengths; there was no consistent CPU inference improvement.

The distinction between memory metrics matters on macOS. The profiling report tracks both RSS and physical footprint; compression can make RSS move independently of a process's broader memory charge. The before/after test used physical footprint and memory maps to investigate the loading overlap. The machine was not isolated: filesystem cache, thermals, and background activity were not controlled. These figures describe this experiment, not a universal benchmark.

## Batching is an API contract, not automatically a speedup

The embedding endpoint accepts either one string or an array. For an array, it validates the inputs and returns vectors in the original order. But the current implementation is **sequential batching**: each input receives its own unpadded forward pass.

Why not simply pad the inputs and stack them into a tensor? In the Candle Qwen3 interface used here, the forward path did not expose a per-input padding mask. Equal tensor shapes are not enough to prove that mixed-length padded inputs receive the correct attention and pooling behavior. The production path therefore keeps each sequence independent. A later experiment tested a narrower right-padding case, discussed below.

In a small local HTTP benchmark with 32-token inputs, one-item requests achieved **6.677 texts/s**, while eight-item sequential batches achieved **6.303 texts/s**. The eight-item median request latency was about **1.27 seconds**, versus **147 ms** for one item. These samples include local HTTP and client-side overhead; they show no consistent throughput gain from sequential batching in this setup. They should not be extrapolated to true tensor batching.

The result is still useful: callers get an ordered multi-input operation, while the implementation retains simple per-input correctness. The production service still uses sequential batching. The tensor and Metal prototypes below were measured separately and have not been promoted to the CLI or HTTP service.

## Bounded concurrency and overload

Inference is blocking work, so it runs on Tokio blocking workers rather than directly on the asynchronous request executor. A semaphore bounds whole jobs. The default admits **one** inference job; an opt-in configuration allows **two**. If capacity is exhausted, the service returns HTTP `429` instead of building an unbounded inference queue.

The permit travels with the blocking task. If the HTTP request is cancelled, the job keeps its slot until the worker exits. Cancellation is checked between steps and inputs, but a native forward already in progress cannot be forcibly interrupted safely. This is an important difference between *request cancellation* and *immediate resource reclamation*.

In four synchronized waves with two clients, allowing two jobs increased accepted throughput from **6.96 to 7.89 texts/s**, while median successful-request latency rose from **287 to 505 ms**. The one-job configuration rejected four of eight requests; the two-job configuration accepted all eight in that small test. These are small local samples, not an SLO or a guarantee of behavior under production traffic. They supported keeping the conservative one-job default.

## Limits are part of the design

The runtime validates work before executing a batch: by default, at most eight texts, 512 tokens per input, and 2,048 total tokens. Limits are configurable only within hard ceilings. It rejects invalid or oversized input instead of silently truncating it. Token counts include special tokens, and the runtime checks the complete batch before starting the first forward pass.

The HTTP server binds to loopback because authentication is not implemented. Its limits bound admitted work and tensor lifetimes; they do **not** guarantee a fixed operating-system RSS ceiling. The current response format is a project-specific early schema, not an assertion of compatibility with any external API.

## Comparing CPU tensor batching with Apple Metal

The next investigation asked a practical question: should I invest in CPU tensor batching, or would an optional GPU path offer more value? I implemented experimental paths and measured both rather than assuming that larger batches or GPU execution would help.

The comparison used an **Apple M3 with a 10-core GPU and 16 GiB unified memory**, macOS 26.6.1, Candle 0.11.0, and the same pinned Qwen3 model in F32. CPU and GPU ran in separate processes using the same Metal-capable release executable. Each case had one warm-up and six timed samples. Timings include tokenization, fresh inference caches, forward passes, pooling, output transfer, and normalization; loading was excluded. Device work was synchronized before timing ended.

The inputs were synthetic, and background activity, thermals, and filesystem cache were not controlled. Six samples are enough to identify large differences in this experiment, but not to establish production tail latency. These are native inference measurements, not HTTP throughput measurements.

| Inputs | CPU sequential | CPU tensor | Metal sequential |
| --- | ---: | ---: | ---: |
| 8 × 32 tokens | 1,184 ms | 755 ms | 278 ms |
| 2 × 512 tokens | 3,690 ms | 3,600 ms | 853 ms |
| 8 mixed-length texts | 4,209 ms | 14,390 ms | 1,025 ms |

Values are median time per complete operation; each row uses the same inputs across strategies. The mixed inputs contained **1,049 real tokens**, but right padding to the longest sequence expanded the tensor to **4,096 positions**. The CPU tensor result was therefore correct in the tested case yet approximately **3.4 times slower** than sequential CPU execution. Exact-length bucketing avoided padding and took **4,129 ms** median, a small difference from sequential execution that six samples cannot establish as a general improvement.

For eight equal-length short inputs, CPU tensor batching reduced median operation latency by about **36%**. At two 512-token inputs, its advantage was much smaller. Sequential Metal, meanwhile, was approximately **4.1–5.5 times faster than sequential CPU** across the measured case medians on this machine. That GPU path ran **one unpadded sequence per forward**; its gain did not come from GPU tensor batching.

## Why restricted right padding can work here

The initial design conservatively avoided padded batches because the pinned Qwen3 interface does not expose a per-input padding mask. The later experiment refined that conclusion for a narrower case.

Qwen3 uses causal attention. When a sequence is **strictly right-padded**, padding positions lie in the causal future of every real token. A real token therefore cannot attend to those trailing positions. With offset zero, unchanged token positions, and pooling at each row’s original final position, the probe produced outputs that matched independent unpadded runs under the checks described below.

That argument is specific to the tested causal embedding path. It does not establish correctness for left padding, bidirectional models, arbitrary attention masks, pooling padded positions, or continuing an incremental cache. Left padding would put pad tokens before real tokens and shift their positions. Correctness also does not eliminate the cost of computing padded positions.

The probe additionally tested **exact-length buckets**: group inputs by token count, run a tensor forward for each group, then scatter vectors back into their original order. This avoids padding but yields little batching when most input lengths are unique. Before any production tensor path, admission control also needs to account for allocated padded positions and concurrent activation memory, not just the sum of real tokens.

## A Metal batching blocker and its implications

The pinned Candle Qwen3 standard-attention path has a causal-mask shape problem for batches larger than one on Metal: the mask data is constructed for one batch element but given a shape containing the batch dimension. The experimental CPU fused path bypasses that builder; the Metal path uses it. The issue is tracked in [Candle issue #3582](https://github.com/huggingface/candle/issues/3582).

For this reason, the GPU experiment deliberately used sequential single-sequence forwards. It did not fork the transformer or introduce an unverified workaround. Metal tensor batching remains blocked until a suitable upstream fix or dependency upgrade is evaluated and tested against mask-shape, per-row, and numerical regressions.

The CPU path still matters: it runs without relying on a supported or available GPU and remains the production fallback. The measured Metal result makes it the more promising **optional** path on this M3; it does not establish the best choice for other machines or workloads.

## Correctness, startup, and memory tradeoffs

Every measured strategy was checked against thirteen saved, trusted Transformers reference vectors. The checks included exact token IDs and ordering, 1,024 dimensions, normalization, and the existing tolerances of maximum component error `1e-4` and cosine agreement `0.99999`. The worst observed component error was approximately **1.04 × 10⁻⁶ on CPU** and **4.28 × 10⁻⁷ on Metal**. These are finite-case checks against reference vectors, not proof of universal equivalence. A fresh Transformers verification also ran for the original eight reference texts after the loader changes; the tensor and GPU comparisons used the saved thirteen-case reference.

Warm inference is only part of the cost. One observed model initialization and load took **1.694 seconds on CPU** and **5.458 seconds on Metal**, including device initialization and weight transfer. Those are single observations, not cold-start distributions. They do not establish a speedup for loading a model to embed one short text; persistent model reuse is important to evaluate.

Loading peak physical footprint was **3.039 GiB on CPU** versus **3.608 GiB on Metal** in the comparison. Apple unified memory does not mean transfers or GPU buffers are free. The CPU suite’s overall peak included a large right-padded tensor workload, so it should not be compared with the Metal suite as though both represented equivalent sequential workloads. Longer-running Metal buffer retention and concurrent GPU workloads remain unmeasured.

## What the evidence supports

The current production CLI and HTTP service still use bounded, sequential CPU inference. The experiments support investigating an **explicitly selected, optional Metal backend** first on this hardware, while preserving the CPU-only build and fallback. Before promotion, the GPU path needs HTTP admission, cancellation, shutdown, device-failure behavior, and longer memory-stability testing. The existing CPU concurrency policy should not automatically be assumed suitable for GPU execution.

For CPU-only deployments, exact-length grouping is a plausible follow-up for short, sufficiently uniform inputs. Strongly uneven right-padded batches performed poorly in this test, so correctness alone is not a reason to make them the default. Metal tensor batching should be reconsidered only after the causal-mask issue is resolved and the fixed path is validated and compared with the already faster Metal sequential baseline.

The main lesson is that “batching” and “GPU” are not performance guarantees. The outcome depends on padding, input lengths, backend behavior, startup, memory, and the workload being served. A local inference runtime needs explicit correctness and resource contracts as well as a benchmark that makes those tradeoffs visible.
