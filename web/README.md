# Local comparison workspace

The Svelte interface keeps input files and pasted text in the current tab. A dedicated Worker runs the shared Rust engine. It receives transferable byte buffers and returns verified byte ranges. The viewer shows one change at a time. It hides unchanged lines by default. Turn off omission to read the shared text up to the neighboring changes, or the whole input for an identical pair, in UTF-8-safe 4 KiB pages.

Word highlighting is independent and enabled by default in plain text. It uses Japanese word segmentation and longest common subsequences within the selected change. The base highlights changes from either side. A missing segmenter, a truncated change (over 4 KiB) or a comparison exceeding one million matrix cells falls back to line highlighting. Display settings never change the comparison or download.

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

Serve a production build over HTTPS or localhost. The first visit automatically prepares the app shell. Wait for **オフライン利用可** before disconnecting. Preparation verifies and caches only the HTML, JavaScript, CSS, worker, and WASM assets for that build. An older open tab can keep its active worker while a newer worker waits to take over. If the network is unavailable before the new version is prepared, the active worker opens a complete saved version and reads its original assets. Choosing **削除して自動準備を停止** removes saved shells and leaves an empty opt-out cache until manual preparation succeeds. Clearing site data or browser eviction can reset that preference. One active worker serializes these operations across tabs. The manifest is committed last. A failed write removes the partial shell. Navigation checks the complete shell, while subresource requests check the marker and one asset. The online-only upload module is fetched after approval and verification. Input, filenames, and comparison output are kept out of Cache Storage and are never queued for later transmission.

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

## Isolated evaluation build

For synthetic inputs only, run `npm run --prefix web build:isolated`.
The build checks the output in `web/isolated/dist` separately from the
public bundle. Serve only that directory on an unused loopback origin
in a clean profile without extensions, sync or previously registered
workers. Use no-store and restrict scripts, workers and connections to
that origin. Block external networking during the test. The local server
must stay available to serve WASM, the engine worker and Markdown on demand.

1. Record requests and storage before opening the generated inputs.
2. Compare two files, cancel another run and use **入力と結果を消去**.
3. Reopen the page and check for empty fields, no result, no registered
   workers and no data in Cache Storage, IndexedDB, OPFS or Web Storage.
4. Check that only static local resources were requested. Stop the server
   and discard the test profile. Repeat with a fresh origin after updates.

The build omits the upload clients, verification script and offline worker.
A self-hosting operator can change the served code. Profile recovery, swap,
clipboard history, extensions, shared machines and user-saved files are
outside the app's control. Clearing the UI provides no secure erasure
guarantee. The public offline cache is a convenience for repeat use and
does not establish a confidential computing environment.

## Layout trial

The regular build reads the distribution mode once before mounting. The `random` mode assigns each browser with equal probability using local storage. The `per-load` mode makes a fresh independent 50/50 draw on every successful page load or reload without reading or changing the stored cohort. Consecutive draws may match. Overrides leave the random cohort intact. Offline or failed lookups use the last applied variant or the original interface on first use. Clearing or blocking storage can reset assignment. No experiment events or documents are uploaded. The isolated build omits the lookup.

The split layout compares pasted text locally after a short pause. Select a line to edit it, or edit the full original texts. Unchanged intervals can be expanded. The line index maps UTF-8 ranges back to UTF-16 editor offsets. The save action exports the same byte-range JSON as the classic two-way viewer. The advanced view retains file input, Markdown, three-way merges and consent-based cloud features. Use it for inputs above 180,000 UTF-16 units, 2,400 newlines or 4,096 code points in one line.
