import initialize, { verified_line_ranges } from "./pkg/diff_wasm.js";

self.onmessage = async ({ data }) => {
  try {
    const initializeStart = performance.now();
    const wasm = await initialize();
    const moduleMs = performance.now() - initializeStart;

    self.postMessage({ status: "started" });
    const computeStart = performance.now();
    const ranges = verified_line_ranges(
      new Uint8Array(data.before),
      new Uint8Array(data.after),
      data.maxLines,
    );

    self.postMessage(
      {
        status: "verified",
        ranges,
        moduleMs,
        computeMs: performance.now() - computeStart,
        wasmMemoryBytes: wasm.memory.buffer.byteLength,
      },
      [ranges.buffer],
    );
  } catch (error) {
    self.postMessage({ status: "failed", message: String(error) });
  }
};
