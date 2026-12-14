import { createWorker } from "../src/paid.ts";
export { Compute, ComparisonWorkflow, DiffContainer, JobStore } from "../src/paid.ts";

const worker = createWorker(async (proof) => proof === "XXXX.DUMMY.TOKEN.XXXX" || /^fixture-[a-f0-9-]{36}$/.test(proof));

export default {
  fetch(request, env, ctx) {
    const local = new Request(request);
    local.headers.set("CF-Connecting-IP", "192.0.2." + (request.headers.get("X-Fixture") ?? "1"));
    return worker.fetch!(local, env, ctx);
  },
} satisfies typeof worker;
