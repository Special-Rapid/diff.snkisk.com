import { createWorker } from "../src/index.ts";
export { ComparisonWorkflow, DiffContainer, JobStore } from "../src/index.ts";

export default createWorker(async (proof) => proof === "XXXX.DUMMY.TOKEN.XXXX" || /^fixture-[a-f0-9-]{36}$/.test(proof));
