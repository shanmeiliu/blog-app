# Codex Browser Bridge: Chrome Automation with MCP and Rust

Codex Browser Bridge is an open-source Chrome extension and local MCP server for browser automation from Codex CLI. It connects to selected tabs in your existing browser, with explicit sharing, approval controls and an optional Rust runtime. This is an independent community project, not an official OpenAI extension. [Get the source and installation guide on GitHub](https://github.com/shanmeiliu/codex-browser-bridge).

I was working on WeightForge, my Rust inference runtime, when I wanted to investigate a GPU experiment in Google Colab. That led to a smaller problem: how could the coding agent in my terminal interact with a browser tab I chose to share?

I already had experience with a Chrome extension through Hiremind Agent. An extension did not seem like an unreasonable project. Rather than stop at the missing integration, I started **Codex Browser Bridge**: a Manifest V3 extension connected to a local MCP server, with explicit tab sharing and approval for browser actions. I built it with Codex, inspected the browser behavior, and then added an optional Rust implementation of the local components.

The working result now goes beyond the first prototype. I choose which tab to share; the agent can inspect visible content, click controls, and replace source in supported Monaco editors with verified readback. Individual approval is the default, with bounded sessions for repeated actions. On Colab, explicit permission in chat can authorize editing and running cells without another popup for each step. It does not automate Google login.

**Updated December 22, 2026:** the bridge now supports multiple MCP sessions with explicitly assigned tabs. The approval workflow and Colab results below reflect the current implementation. The Rust performance tables remain the original December 20 measurements; neither later dependency updates nor the new broker architecture received a representative performance rerun.

The Rust comparison was also more interesting than a simple rewrite story. **Rust started much faster and had much smaller resident-memory snapshots. It did not improve warm median read latency in the benchmark.** Keeping both implementations turned out to be useful.

## How to connect Codex CLI to Chrome

The [installation guide](https://github.com/shanmeiliu/codex-browser-bridge#install-locally) covers Node.js 24+, Chrome 116+ on macOS/Linux, loading the unpacked extension, registering Chrome's native host and adding the local stdio MCP server to your trusted project's configuration. The Rust runtime is optional. The bridge needs no ChatGPT desktop app or separate model API key; the coding agent retains its own account requirements.

After setup, click **Connect**, ask the intended chat to call `browser_status`, select its connection code and share a tab. After an extension reload, each chat must reconnect by calling a browser tool and its tabs must be shared again. Installing the extension alone does not grant an agent access to every tab.

## The architecture: a shared native host and separate MCP clients

The browser extension and the command-line agent do not share a process or a standard-input stream. Chrome launches its native host, which owns a shared private Unix socket. Each Codex MCP session launches a separate server process that connects as a client:

```mermaid
flowchart LR
    A[Codex session A] <-->|MCP over stdio| B[MCP server A]
    F[Codex session B] <-->|MCP over stdio| G[MCP server B]
    B <-->|Private Unix socket| C[Chrome native host / shared broker]
    G <-->|Private Unix socket| C
    C <-->|Framed stdio| D[Extension service worker]
    D <-->|Exact document| E[Explicitly shared tab]
    U[User: share and approve] --> D
```

The first implementation used JavaScript and Node for both local processes. The optional Rust version packages both roles into one executable, launched with either `serve` or `native-host`. The extension is shared by both implementations.

[Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) provides the extension-to-local-process connection. A native-host manifest identifies the executable and the specific extension origin permitted to use it. In this prototype, native messages and socket messages use a four-byte little-endian length followed by UTF-8 JSON, with our own **256 KiB payload limit**.

The Unix socket lives in a user-owned directory with mode `0700`; the socket has mode `0600`. That isolates other operating-system users, not malicious software already running as the same user. There is no local HTTP bridge listener exposed to websites. The MCP server's stdout belongs to the protocol; readiness messages and errors go to stderr.

## Sharing a tab is a separate capability

The extension requests only three Chrome permissions:

```json
["activeTab", "scripting", "nativeMessaging"]
```

Chrome's [`activeTab` permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) grants temporary access after a user invokes the extension. It avoids requesting broad access to every website. The bridge adds a stricter application-level grant: I must explicitly share the current tab, and the grant records the exact document ID and the owning MCP client ID. With multiple clients connected, I choose the receiving session in the popup using the code returned by its `browser_status` tool. A reload, navigation, tab close, disconnect, explicit revocation, or 15-minute expiry ends that sharing.

That distinction matters. Chrome's temporary permission can survive some same-origin navigations; the bridge should still stop treating an earlier document as shared. A matching tab ID alone is insufficient.

The MCP surface is small:

| Tool | What it does |
| --- | --- |
| `browser_status` | Reports browser readiness and this connection's client ID |
| `browser_list_tabs` | Lists only tabs explicitly assigned to this client |
| `browser_read_tab` | Reads visible text and controls, including open shadow roots and accessible same-origin frames |
| `browser_click` | Clicks a current snapshot control after individual or applicable session authorization |
| `browser_fill` | Replaces ordinary field text or supported Monaco source; editor changes require exact readback |
| `browser_start_notebook_session` | Starts bounded editing and execution in one shared Colab notebook after explicit chat authorization |
| `browser_stop_notebook_session` | Stops the session; it does not interrupt code already running |

Reading returns a snapshot ID and bounded element IDs such as `e1`. It does not give the agent an arbitrary JavaScript evaluator. A mutation must refer to the latest snapshot. Before execution, the extension checks that the target is still connected, eligible, and consistent with its recorded fingerprint, then injects into the exact document.

The snapshot excludes password, hidden, and file inputs. Page text and labels remain untrusted data, and visible content can still be private. These controls reduce the scope of access; they do not prove that a website or a label is trustworthy.

## The first useful bug was visual

After installing the extension, I clicked **Share this tab**. Nothing about the button changed, so I assumed sharing had failed.

It had succeeded. The MCP tool could list the shared tab. The interface simply had no clear confirmation.

The fix was small: the popup now checks whether the active tab is actually shared, changes the button to **“✓ This tab is shared”**, gives it a distinct green treatment, and displays a status message. That feedback follows actual grant state rather than assuming the click succeeded or treating any shared tab as the current one.

For an agent tool, this is more than decoration. The user needs to see what access they have granted, when it has ended, and whether an action is waiting for approval. Transport correctness alone does not communicate that state.

## Repeated approval became the next usability bug

The first Colab attempts exposed another problem: approving the source edit, opening the extension again to approve Run, and repeating that cycle for every cell consumed more attention than the task itself. Some requests expired while I was looking for the correct approval control. A successful source edit also did not mean the cell had executed.

I added two bounded alternatives. The general selected-control session lets me review and approve up to twenty exact control/action pairs in the popup. The separate Colab mode lets the local MCP client convey my explicit chat permission to edit and execute cells in one already shared notebook, without asking for the same permission again in the popup.

Both modes last at most ten minutes and fifty actions, capped by the fifteen-minute sharing grant. The popup shows the active session and remaining budget, the badge reads **AUTO**, and **Stop all sessions** revokes it. Navigation, reload, disconnect, expiry and failed action verification also end access. Fresh snapshots are still required for each action.

The notebook mode allows main-document Monaco replacement and buttons labelled exactly **Run cell**. It does not silently authorize Run all, account controls, forms or other tabs. New cells can be inspected and used within that narrow scope. Source replacement is limited to 10,000 UTF-16 units, and an unverified replacement must not be followed by execution.

There is a real tradeoff here: **the bridge cannot independently authenticate chat consent**. It trusts the local client to start a session only after the user authorizes the task. A supplied authorization string is an assertion, not proof. Notebook code can access runtime files, network, mounted drives and available credentials; restricting the browser controls does not sandbox cell semantics. The agent still has to respect the task and separate permissions, including large downloads. Stopping the session cannot undo a click or stop code already running.

The popup review flow also needed visible loading, empty-result and stale-snapshot feedback. A regression test now checks that polling cannot swallow a Stop click. These were practical fixes discovered by using the tool, not by measuring serialization speed.

## A second conversation exposed a process-ownership mistake

The first bridge worked in one conversation, but another Codex session could not attach: each MCP server tried to own the same socket. The fix was to move that ownership to Chrome's native host. Up to eight MCP clients can now connect without replacing one another, and their tools remain discoverable even before the browser connects.

Each client gets a host-generated identity. A shared tab belongs to one client; another cannot read or operate it even if it knows the grant ID. Sharing the tab with a different client creates a fresh grant and clears snapshots, pending approvals and continuous sessions. The popup also supports disconnecting one selected client. It refuses handoff while an action is already dispatched.

The v2 handshake requires the extension to acknowledge ownership support before browser work is forwarded. An old extension cannot silently receive requests without enforcing the new rules. No dependency or shipped browser permission was added. Live use then exposed confusing connection feedback: only one entry appeared until the other chat called `browser_status`. A later screenshot showed both distinct connections. No hidden-entry routing defect was reproduced. The popup now shows the connection count and shared-tab counts, with a short reconnect hint; the detailed handoff and cancellation cases were checked separately with fixtures.

This is connection isolation, not authenticated conversation identity. If an application reuses one MCP process across several chats, the bridge cannot distinguish those chats. There is still only one browser/native host per configured endpoint.

## Why Rust belongs in the local bridge

I prefer Rust for native tooling, but rewriting the browser extension in Rust would still require JavaScript bindings for Chrome APIs and DOM access. That would add a WebAssembly boundary without removing the browser-specific code.

The local processes were a more useful place to add Rust. A compiled executable can provide both the MCP server and native host without requiring Node at runtime. I used the [official Rust MCP SDK](https://github.com/modelcontextprotocol/rust-sdk), `rmcp`, rather than implementing JSON-RPC and MCP negotiation from scratch.

The two implementations expose the same tools and native-message format. That made four interoperability combinations possible: Node server with Node host, Node with Rust, Rust with Node, and Rust with Rust. All four passed the same integration tests. This let the Rust version remain an optional addition while the installed JavaScript bridge continued working.

## Cancellation must reach the browser boundary

The shared host permits one forwarded browser request globally, with one outstanding request per client. Extra work receives a busy error rather than entering an unbounded job queue. Broker-local status remains available while another client works, and the extension independently permits one pending approval.

Approval expires after 60 seconds; the local request timeout is 65 seconds. Cancellation, timeout or a dropped handler closes only the originating client's socket. The host updates the extension's client list, revoking that client's grants and pending approval while other clients remain connected. Capacity stays occupied until the browser acknowledges the cancelled request. If the browser never responds within the recovery deadline, the host fails closed and disconnects all clients.

The Rust client takes its socket into the in-flight future, so dropping that future closes the connection. Its semaphore bounds admission. A reconnect receives a new identity and needs fresh tab sharing; it does not inherit old permissions.

There is also a parsing detail worth preserving. An async selection can switch between a newly submitted job and incoming socket data. Restarting a partially consumed `read_exact` operation could lose framing state. The broker uses a framed codec that retains partial input across those selections.

Cancellation is not rollback. If I have already approved an action and execution has begun, losing the response cannot undo the browser change. The next step must inspect current state before retrying.

## What the tests actually exercised

The lightweight suite covers framing bounds, Unicode, permissions, response correlation, request limits, approval policy, stale targets, cancellation, and cleanup. The Rust unit tests also check socket collision and symlink refusal, malformed handshake recovery, cancelled-stream closure, framing and tool validation.

For the browser check, I used a disposable Chromium profile and a harmless local fixture. The full browser suite ran simultaneous Node and Rust MCP clients through each native-host implementation. It checked:

- Different client identities and owner-filtered tab lists.
- Rejection of another client's grant, and fresh-grant handoff without inherited approvals.
- Cancellation or closure of one client while the other client and shared host remain usable.
- Busy responses during competing work.
- Reading actual DOM text and controls through the extension worker.
- Rejecting a text edit without executing it.
- Waiting for approval before filling the field.
- Executing an approved fill and click.
- Rejecting access after the page reloaded.
- Replacing source in a real Monaco editor and verifying the stored model text.
- Starting a chat-authorized notebook session, editing and clicking Run without individual popup approval.
- Restoring individual approvals after Stop, and ending sessions after failed editor verification.

The test uses the actual MCP server, Unix socket, and native-host process. **Chrome's native port is adapted through Playwright**, and a temporary extension copy gets fixture-only host permissions to substitute for the toolbar gesture unavailable in this headless test. The notebook test serves local fixtures at a simulated Colab origin; Monaco is real, but the Run handler does not execute on Google's service. The shipped permissions are unchanged.

That is a meaningful integration check, with a clear boundary: it does not test Chrome launching a registered Rust host in my signed-in profile. Separate user-authorized live Colab checks verified source replacement and Run dispatch. The older individual-approval workflow completed a CUDA smoke test; the new chat-authorized workflow reached a free-GPU quota error before its cell could execute. Those are different results, and I do not count a simulated Run handler as evidence of remote execution.

## A fair speed comparison needs a smaller question

“Is the Rust version faster?” could mean startup, serialization, website interaction, or the total time an agent takes to finish a task. I measured **local bridge overhead** and kept browser correctness as a separate test.

For list and read calls, the measured path was:

```text
Identical MCP client
  → actual MCP server
  → private Unix socket
  → actual native host
  → fixed simulated Chrome reply
  → response back to the client
```

The simulator removes DOM traversal, website rendering, navigation, model reasoning, and human approval time. It also means the measured calls per second are not browser-action throughput.

The machine was an **Apple M3 with 8 logical CPUs and 16 GiB RAM**, running macOS 26.6.1 arm64. JavaScript used Node 24.14.1 and MCP server SDK 2.6.0. Rust used rustc 1.96.0, an optimized release build, and `rmcp` 3.16.0. The common driver used MCP client SDK 2.6.0. These are two complete implementations with different server SDKs, not an isolated test of language speed.

There were seven fresh process pairs per implementation. Each workload had 50 untimed warm-up calls and 500 timed calls per trial: **3,500 samples per workload and implementation, 28,000 timed calls overall**. Runtime order alternated and workload order rotated. Every response was checked for exact fixture equality outside its individual latency interval. No outliers were discarded. Thermals, background activity, and CPU scheduling were not controlled.

## Warm calls: Rust did not win the read medians

These are historical v1 results from December 20, before the shared broker. Values are pooled local call latencies in milliseconds:

| Workload | Node median | Rust median | Node p95 | Rust p95 |
| --- | ---: | ---: | ---: | ---: |
| Connection status, server only | 0.0397 | 0.0390 | 0.0942 | 0.0528 |
| List one shared tab | 0.0951 | 0.0960 | 0.1508 | 0.1091 |
| Read: 1,000 text characters, 10 controls | 0.1057 | 0.1206 | 0.1682 | 0.1351 |
| Read: 50,000 text characters, 100 controls | 0.4064 | 0.4478 | 0.5914 | 0.4820 |

Rust's median was **14.1% higher for the small read and 10.2% higher for the large read**. The absolute differences were about 15 and 41 microseconds. Small-read per-trial medians overlapped; these results do not establish a universal ranking. Rust had lower pooled p95 values in this run, which also should not be promoted into a production tail-latency guarantee.

Observed serial rates tell a similar story for reads:

| Workload | Node calls/s | Rust calls/s |
| --- | ---: | ---: |
| Status | 19,347 | 22,402 |
| List one shared tab | 9,505 | 10,155 |
| Small read | 8,659 | 7,717 |
| Large read | 1,913 | 1,840 |

Those rates are the median across seven trial loops and include the driver's response-validation work. They are not the reciprocal of pooled median latency: the aggregates and timed boundaries differ.

I have not profiled enough to assign the differences to JSON parsing, SDK internals, threading, scheduling, or another component. V8's optimized JavaScript is a capable baseline. A rewrite is not evidence of a speedup, and a microbenchmark should not be stretched into a claim about an agent navigating a real website.

## Startup and resident memory: a stronger case for Rust

Startup was measured separately with 15 fresh process pairs per implementation, alternating runtime order. Filesystem caches were not flushed, so these are fresh-process starts, not cold-machine starts.

| Startup milestone, median | Node | Rust |
| --- | ---: | ---: |
| MCP process spawned and initialization complete | 85.88 ms | 2.60 ms |
| Native host spawned and attachment observed | 26.29 ms | 2.95 ms |

The native-host observation includes status polling at roughly 1 ms intervals. Fifteen samples cannot establish startup tails, but the startup difference is substantial in this experiment. A persistent bridge pays that cost when it starts, rather than on every tool call.

I also sampled each child process's RSS outside the timed loops. These are median snapshots after all four workloads across the seven independent trials:

| Process | Node RSS | Rust RSS |
| --- | ---: | ---: |
| MCP server | 194.67 MiB | 5.63 MiB |
| Native host | 59.73 MiB | 3.41 MiB |

RSS is neither peak memory nor unique physical footprint. Shared pages can appear in more than one process, so adding these numbers does not give exact unique RAM consumption. The common driver and simulated Chrome responder are excluded. I did not force garbage collection or take heap profiles; retained memory after this workload is not evidence of a leak.

The Rust release executable was approximately **4 MiB**. For a background utility, a self-contained executable, smaller observed resident set, and faster startup are useful outcomes even when warm request medians do not improve.

## Reproducing the experiment

From a local checkout with the development dependencies installed:

```bash
cargo build --release --manifest-path rust/Cargo.toml --locked

node scripts/benchmark-runtimes.mjs \
  --trials 7 --samples 500 --warmup 50 --startup-trials 15 \
  --output artifacts/runtime-benchmark.json
```

The current benchmark driver supports the v2 broker and records machine details, individual timed samples, trial order, throughput, and memory snapshots. It has passed a tiny compatibility smoke run, not a new representative benchmark. In particular, v2 status performs a broker round trip, unlike the historical server-only status measurement. Running this command on current code measures the new architecture; it does not reproduce the old topology exactly. Its environment collection currently uses macOS tools. The [recorded benchmark summary](./data/browser-bridge-runtime-2026-12-20.json) retains machine information, settings, trial summaries, and source/lockfile checksums. The [source repository is public](https://github.com/shanmeiliu/codex-browser-bridge); the extension is still an unpacked development extension, not a published store package.

The dependency review subsequently moved the Node MCP SDK to 2.4.0 and Rust `rmcp` to 3.12.1 to meet a fourteen-day release-age policy. The timing tables above describe the original SDK versions, not this revised dependency graph. The project now checks locked npm and Rust release ages, and its Rust CI checks advisories before compilation. These checks reduce specific risks; an older package or a clean advisory scan is not a guarantee of safety.

The remaining validation commands are:

```bash
npm run check
npm test
cargo fmt --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path rust/Cargo.toml --locked
node test/rust-interop.mjs rust/target/release/codex-browser-bridge-rs

# With Playwright Chromium installed at this example location:
PLAYWRIGHT_BROWSERS_PATH=/path/to/playwright-browsers \
  node test/runtime-browser.e2e.mjs
```

The latest checks passed locally: 41 lightweight JavaScript tests, seven Rust tests, 12 cross-runtime interoperability checks, the disposable Chromium smoke and the full browser suite with mixed MCP clients through both Node and Rust native hosts. Formatting, Clippy, and the release build also passed. These are local results; hosted CI and extension-store validation are separate checks.

## Returning to the original Colab task

The bridge eventually did drive the notebook far enough to compile and run a small Rust/Candle CUDA compatibility probe. The free runtime provided a **Tesla T4 with 15,360 MiB VRAM**, driver 580.82.07 and CUDA toolkit 13.0.88. Rust 1.96.0 was installed only under the disposable runtime's `/content` directory, without changing shell profiles.

The probe used Candle 0.11.1 and F32. Its four source files were transferred with a SHA256 integrity check, then built with a pinned lockfile and bounded compiler parallelism. Dependency download and release compilation took **933.369 seconds—15 minutes 33 seconds**. That is setup time, not inference latency.

Both CUDA and CPU runs passed the small matrix-multiplication and causal masked-softmax checks. Their tested outputs were identical, with maximum error **5.96e-8** against the analytic values, below the **1e-6** tolerance. No model weights were downloaded or loaded. This establishes basic operation compatibility on that T4; it does not verify Qwen embeddings, full-model memory use or a GPU speedup.

The next live check tested the new chat-authorized workflow. Editor replacement passed exact readback, and the extension clicked **Run cell** without an extra popup. Colab then refused to allocate a GPU because the account's free usage limit had been reached. The environment-check cell did not execute. I stopped the bridge session; no compute was purchased or CPU fallback selected.

That result captures both progress and a limitation: the repeated browser approvals are resolved for this notebook scope, while free GPU availability remains outside the bridge's control. The full Qwen CUDA comparison still needs model-download authorization, numerical reference checks and comparable CPU/GPU measurements.

## What I would do next

I would keep the JavaScript version as a working baseline and make the Rust runtime an explicit option. Its measured operational benefits justify keeping it; a warm read-speed claim does not.

The next performance task is a full Qwen CPU/CUDA comparison when a GPU runtime is available, with the same weights, inputs and tolerances. For the bridge, I want a representative rerun of the shared-broker benchmark and clearer expiry and reconnection feedback, while preserving explicit sharing and a visible Stop control. Notebook editor support and accessible same-origin frame inspection now work; uploads and actions requiring trusted user gestures remain limitations.

What made this project worth recording was the sequence: turn a missing integration into a small tool, make access visible to the user, preserve the protocol while adding a native runtime, and measure before choosing a default. The bridge works, the Rust option has a practical role, and the benchmark gave a more useful answer than the one I expected.
