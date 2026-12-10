import initialize, { verified_line_ranges, verified_merge_ranges } from "../../target/web-wasm/diff_wasm.js";

self.onmessage = async ({ data }) => {
  try {
    await initialize();
    const [first, second, third] = (data.buffers as ArrayBuffer[]).map(
      (buffer) => new Uint8Array(buffer),
    );
    const lineBudget = 10_000_000;
    const ranges = data.mode === 3
      ? verified_merge_ranges(first, second, third, lineBudget)
      : verified_line_ranges(first, second, lineBudget);
    self.postMessage({ ranges }, { transfer: [ranges.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
