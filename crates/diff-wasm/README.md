# Browser WASM probe

This probe runs the same Rust line diff in a dedicated module Worker. The page reads two File objects, transfers their byte buffers to the Worker, verifies both reconstruction directions, and returns packed UTF-8 byte ranges. Each hunk contains four numbers in before-start, before-end, after-start, after-end order.

A result includes file read, module initialization, the WASM call including reconstruction, and the full Worker round trip. The WASM memory value is the allocated WebAssembly linear memory size at completion. Browser-wide resident memory has no measurement in this probe. Cancelling terminates the worker and discards its result. File reads already in progress can finish, but their results are discarded before any Worker starts.

## Reproduce

From the repository root, install the pinned toolchain's `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.130. Build and serve the probe over localhost.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.2.130 wasm-bindgen-cli
bash crates/diff-wasm/build-probe.sh
python3 -B crates/diff-wasm/make-fixtures.py
python3 -m http.server 19811 --bind 127.0.0.1 --directory target/probe-web
```

Open `http://127.0.0.1:19811/?run=smoke` for a known Japanese insertion, invalid UTF-8, and cancellation. Open `?run=benchmark` for two Worker runs per fixture at the Native probe's input sizes. Fixture downloads and manifest size and SHA-256 validation are local and take place before the timed File read. The first and repeat runs start fresh Workers. Browser cache conditions depend on how the page was loaded. Record the instrumented browser, device, exact result, and source revision alongside any performance claim.

## Combining independent comparisons

`merge_verified_edits` accepts the three original byte arrays, two packed
`verified_line_ranges` results (base to left and base to right), and the line
budget. It checks UTF-8, whole-line boundaries, ordering and reconstruction in
both directions before running the same conflict grouping as
`verified_merge_ranges`. Invalid results throw. Byte coverage alone cannot
establish that repeated lines were aligned identically. Callers must use the
same comparison algorithm and bind both results to the current inputs.
Build the WASM module before running the web tests.
