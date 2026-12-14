# Local comparison workspace

The Svelte interface keeps input files and pasted text in the current tab. A dedicated Worker runs the shared Rust engine. It receives transferable byte buffers and returns verified byte ranges. The visible result reads only the selected diff region and bounded surrounding context, regardless of the total file size.

Two-way mode compares two inputs and exports the change ranges as JSON (UTF-8 byte offsets). Three-way mode presents unresolved conflicts as choices between base, left, and right and enables a complete merge download after all conflicts are resolved. Editing an input cancels any comparison and clears its previous result. The optional Markdown preview formats only the selected change excerpt. Raw HTML stays visible as text, links display their labels, and images display their alternative text. The original bytes are used for exports.

## Run locally

Install the repository's pinned Rust toolchain, its `wasm32-unknown-unknown` target, and wasm-bindgen-cli 0.2.130. Use Node 22.12 or newer.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.2.130 wasm-bindgen-cli
npm ci --prefix web
bash web/scripts/build-wasm.sh
npm run --prefix web dev
```

Run `npm run --prefix web check` and `npm run --prefix web build` for type checking and a production build. For browser smoke testing, load the sample, compare it in both modes, advance between changes, resolve the three-way conflict and save the result.

## Prepare for offline use

Serve a production build over HTTPS or localhost. Select **オフラインの準備** and follow the reload status. Preparation verifies and caches only the HTML, JavaScript, CSS, worker, and WASM assets for that build. An older open tab can keep its active worker while a newer worker waits to take over. If the network is unavailable before the new version is prepared, the active worker opens a complete saved version and reads its original assets. The removal control clears this application's offline copies. Input, filenames, and comparison output are kept out of Cache Storage and are never queued for later transmission.

## Planning an optional comparison

The line ID planner runs locally. It proposes at most one pair, choosing the
largest byte saving over the original pair. It skips empty inputs, inputs over
40 MB, 10 million code points or 65,536 lines, and pairs that would expand.
These are eligibility limits for assistance, not local comparison limits.

The candidate body starts with the first encoded length (uint32 big-endian).
Each line including its original terminator maps to a job-local integer encoded
as six lowercase hex digits and LF. This reveals order, counts and repetitions,
so transmission requires explicit consent. The planner makes no requests.
Mapped offsets still require byte reconstruction against the same inputs.

## Optional assistance

Local processing is the default. Automatic mode considers assistance at
1,000,000 aggregate input bytes. The explicit assist option also considers
smaller inputs. Both show the selected pair and encoded body length first.
Only approval for this comparison starts the separate verification frame.
Declining, unavailable capacity or a failed verification keeps computation
local. Cancellation aborts requests and terminates the worker; a request
already sent cannot be recalled.

The browser sends one encoded pair to [the Worker](../cloud/README.md).
In three-way mode it compares the remaining pair locally and verifies both
edit streams before grouping conflicts. In two-way mode the same checks
run with an unchanged third input. If verification fails, the browser
recomputes locally. This path still needs the original inputs in memory.

## Full-text comparison

Building with VITE_CONTAINER_JOBS=true enables a separate choice on configured
origins. Automatic and line ID modes never select it. For each comparison,
validate UTF-8 and count the inputs before asking permission to send their
complete contents. On approval, verify the visitor and obtain a job before
uploading unnamed blobs to [the paid Worker](../cloud/README.md). Avoid
confidential data. The client verifies the returned edit ranges with WASM
and handles conflict resolution and saving locally. Declining or a failed
job falls back to local comparison. Cancellation cannot recall sent bytes.
