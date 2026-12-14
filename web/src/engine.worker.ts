import initialize, { verified_line_ranges, verified_merge_ranges, merge_verified_edits } from "../../target/web-wasm/diff_wasm.js";
import { eligibleForJob, unpackEdits } from "./job-edits";
import { planAssignment } from "./line-ids";

const lineBudget = 10_000_000;

function ask(body: Uint8Array, side: number): Promise<Uint32Array | null> {
  return new Promise((resolve) => {
    self.onmessage = ({ data }: MessageEvent<unknown>) => {
      const reply = data && typeof data === "object" && "reply" in data ? data.reply : null;
      resolve(reply instanceof Uint32Array ? reply : null);
    };
    self.postMessage({ body, side }, { transfer: [body.buffer] });
  });
}

type ComparisonInputs = [Uint8Array, Uint8Array] | [Uint8Array, Uint8Array, Uint8Array];

async function assisted(inputs: ComparisonInputs, fullText: boolean) {
  if (fullText) {
    if (!inputs.every(eligibleForJob)) return null;
    const reply = await ask(new Uint8Array(), 0);
    if (!reply) return null;
    const [first, second, third] = inputs;
    const [a, b] = unpackEdits(reply, inputs.length === 3);
    const merged = merge_verified_edits(first, second, third ?? first, a, b, lineBudget);
    return inputs.length === 3 ? merged : a;
  }
  const plan = planAssignment(inputs);
  if (!plan) return null;
  const reply = await ask(plan.body, plan.side);
  if (!reply) return null;
  const remote = plan.restore(reply);
  const [base, left, right] = inputs;
  if (inputs.length === 2) {
    // Reuse the verified edit path, with an unchanged second side.
    merge_verified_edits(base, left, base, remote, new Uint32Array(), lineBudget);
    return remote;
  }
  if (!right) return null;
  const local = verified_line_ranges(base, plan.side === 1 ? right : left, lineBudget);
  return merge_verified_edits(base, left, right,
    plan.side === 1 ? remote : local, plan.side === 1 ? local : remote, lineBudget);
}

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  try {
    if (!data || typeof data !== "object" || !("buffers" in data) || !("mode" in data) ||
        !("assist" in data) || typeof data.assist !== "boolean" ||
        !("fullText" in data) || typeof data.fullText !== "boolean")
      throw new TypeError("Invalid comparison request");
    await initialize();
    const buffers = data.buffers;
    if (!Array.isArray(buffers) || (data.mode !== 2 && data.mode !== 3) || buffers.length !== data.mode)
      throw new RangeError("Invalid comparison inputs");
    const read = (buffer: unknown) => {
      if (!(buffer instanceof ArrayBuffer)) throw new TypeError("Expected input buffer");
      return new Uint8Array(buffer);
    };
    const first = read(buffers[0]), second = read(buffers[1]);
    const inputs: ComparisonInputs = data.mode === 3 ? [first, second, read(buffers[2])] : [first, second];
    const shared = data.assist ? await assisted(inputs, data.fullText).catch(() => null) : null;
    const ranges = shared ?? (inputs.length === 3
      ? verified_merge_ranges(first, second, inputs[2], lineBudget)
      : verified_line_ranges(first, second, lineBudget));
    self.postMessage({ ranges, assisted: shared !== null }, { transfer: [ranges.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
