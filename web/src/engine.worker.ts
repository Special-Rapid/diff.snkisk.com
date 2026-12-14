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

async function assisted(inputs: Uint8Array[], fullText: boolean) {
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
  const local = verified_line_ranges(base, plan.side === 1 ? right : left, lineBudget);
  return merge_verified_edits(base, left, right,
    plan.side === 1 ? remote : local, plan.side === 1 ? local : remote, lineBudget);
}

self.onmessage = async ({ data }) => {
  try {
    await initialize();
    const inputs = (data.buffers as ArrayBuffer[]).map((buffer) => new Uint8Array(buffer));
    const [first, second, third] = inputs;
    const shared = data.assist ? await assisted(inputs, data.fullText).catch(() => null) : null;
    const ranges = shared ?? (data.mode === 3
      ? verified_merge_ranges(first, second, third, lineBudget)
      : verified_line_ranges(first, second, lineBudget));
    self.postMessage({ ranges, assisted: shared !== null }, { transfer: [ranges.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
