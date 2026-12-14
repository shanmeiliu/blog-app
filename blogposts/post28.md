# Building WeightForge: Local Embedding Inference in Rust, from Numerical Correctness to Bounded Concurrency

A local embedding endpoint looks deceptively simple: accept text, run a model, return a vector. The interesting engineering starts when that endpoint has to produce the *right* vector, fit within a laptop's memory, remain responsive under load, and explain what its performance numbers actually mean.

WeightForge is my exploration of those problems: a native Rust CLI and HTTP service for running an open-weight embedding model locally. Its first implementation runs **Qwen3-Embedding-0.6B** on CPU using Candle. Python and PyTorch are used for development-time reference checks, not for production inference.

This post describes the current local prototype and measurements from my own machine. It is not a claim that the runtime is production-proven or faster than established inference engines. The implementation and benchmark artifacts discussed here were local, uncommitted work at the time of writing.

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

Why not simply pad the inputs and stack them into a tensor? In the Candle Qwen3 interface used here, the forward path did not expose a per-input padding mask. Equal tensor shapes are not enough to prove that mixed-length padded inputs receive the correct attention and pooling behavior. Rather than claim a fast batch path without validating those semantics, I kept each sequence independent.

In a small local HTTP benchmark with 32-token inputs, one-item requests achieved **6.677 texts/s**, while eight-item sequential batches achieved **6.303 texts/s**. The eight-item median request latency was about **1.27 seconds**, versus **147 ms** for one item. These samples include local HTTP and client-side overhead; they show no consistent throughput gain from sequential batching in this setup. They should not be extrapolated to true tensor batching.

The result is still useful: callers get an ordered multi-input operation, while the implementation retains simple per-input correctness. Faster tensor-level batching remains future work, contingent on a correct masking strategy and fresh measurements.

## Bounded concurrency and overload

Inference is blocking work, so it runs on Tokio blocking workers rather than directly on the asynchronous request executor. A semaphore bounds whole jobs. The default admits **one** inference job; an opt-in configuration allows **two**. If capacity is exhausted, the service returns HTTP `429` instead of building an unbounded inference queue.

The permit travels with the blocking task. If the HTTP request is cancelled, the job keeps its slot until the worker exits. Cancellation is checked between steps and inputs, but a native forward already in progress cannot be forcibly interrupted safely. This is an important difference between *request cancellation* and *immediate resource reclamation*.

In four synchronized waves with two clients, allowing two jobs increased accepted throughput from **6.96 to 7.89 texts/s**, while median successful-request latency rose from **287 to 505 ms**. The one-job configuration rejected four of eight requests; the two-job configuration accepted all eight in that small test. These are small local samples, not an SLO or a guarantee of behavior under production traffic. They supported keeping the conservative one-job default.

## Limits are part of the design

The runtime validates work before executing a batch: by default, at most eight texts, 512 tokens per input, and 2,048 total tokens. Limits are configurable only within hard ceilings. It rejects invalid or oversized input instead of silently truncating it. Token counts include special tokens, and the runtime checks the complete batch before starting the first forward pass.

The HTTP server binds to loopback because authentication is not implemented. Its limits bound admitted work and tensor lifetimes; they do **not** guarantee a fixed operating-system RSS ceiling. The current response format is a project-specific early schema, not an assertion of compatibility with any external API.

## Is tensor batching the right next step?

Tensor batching is feasible in principle, but the mixed-length version is **not a drop-in change in the current implementation**. The Candle Qwen3 forward interface reviewed for this prototype does not expose the per-input padding mask needed to establish correct mixed-length padded behavior. A correct implementation would need a suitable backend interface or changes to the model path, followed by comparison against independent unpadded inference. Equal-length batches or length bucketing could narrow the problem, but neither has been implemented or benchmarked here.

GPU acceleration is a separate option, and it may provide a better return than optimizing CPU batching for some workloads. This prototype has only measured CPU F32 execution; it has not established whether its Qwen3 path runs correctly on Apple Metal, how much memory that path would need, or whether it would improve end-to-end latency or throughput. Those are experiments to run, not conclusions to assume from the existence of a GPU.

| Direction | Potential benefit | What still needs evidence |
| --- | --- | --- |
| Keep sequential CPU inference | Portable baseline on machines without an available or supported GPU; predictable per-input semantics | Better measurements on representative workloads and hardware |
| Add CPU tensor batching | May improve throughput for suitable workloads | Correct masks and pooling, numerical agreement, memory, latency, and measured throughput |
| Investigate GPU inference | May accelerate suitable model workloads | Backend and model support, correctness, memory, setup cost, and comparable end-to-end benchmarks |

The CPU path has practical value when a GPU is unavailable, unsupported, shared with another workload, or not worth the setup and memory tradeoff for a small deployment. It is not automatically the best choice when a suitable GPU is available. My next step would be to check the actual model and backend support, then run a small, reproducible CPU-versus-GPU experiment alongside a batching feasibility prototype. The results should drive the implementation decision.

## What I would build next

The next useful optimization is not necessarily the one that makes a microbenchmark look best. I would investigate:

- **Correct tensor batching:** establish masking and pooling semantics for mixed-length inputs, then compare outputs with independent unpadded runs.
- **Precision and memory:** explore lower-precision storage or quantization, with a separate numerical and retrieval-quality evaluation.
- **Representative workloads:** benchmark actual length distributions and report throughput, latency, memory, and rejection rates separately.
- **End-to-end retrieval:** evaluate how the embeddings behave in a RAG pipeline, rather than treating vector agreement alone as proof of search quality.
- **Operational behavior:** characterize cancellation, startup, and resource contention under longer-running workloads.

WeightForge has made the boundary between model correctness and service engineering much more concrete for me. A useful local inference system is not just a forward pass: it is a set of explicit contracts around numerical behavior, resource ownership, workload limits, and evidence for the tradeoffs chosen.
