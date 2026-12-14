import { INPUT_LIMIT, JOB_LIFETIME, RESULT_LIMIT, slots } from "./state.ts";
import type { Job, Mode, Slot, Upload } from "./state.ts";

export type JobRow = { id: string; created: number; phase: string; record: string };
export const jobIdFormat = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const integer = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validUpload(value: unknown, prefix: string): value is Upload {
  if (!object(value) || !integer(value['bytes'], INPUT_LIMIT)) return false;
  const { attempts, lease, stored } = value;
  if (attempts === undefined) return lease === undefined && stored === undefined;
  if (attempts !== 1 && attempts !== 2) return false;
  const local = (key: unknown) => typeof key === "string" &&
    key.startsWith(prefix) && jobIdFormat.test(key.slice(prefix.length));
  if (stored !== undefined) return lease === undefined && local(stored);
  return object(lease) && local(lease['key']) && integer(lease['until']);
}

// Original rows predate network accounting and per-container slots. Keep them
// readable for cancellation and expiry. Only a job with a slot can be claimed.
function matches(value: unknown, row: JobRow, capacity: number): value is Job {
  if (!object(value) || typeof row.id !== "string" || !jobIdFormat.test(row.id) ||
      value['id'] !== row.id || value['created'] !== row.created || value['phase'] !== row.phase ||
      !integer(value['created']) || !integer(value['expires']) || value['expires'] !== value['created'] + JOB_LIFETIME ||
      !integer(value['retireAfter']) || (value['mode'] !== 2 && value['mode'] !== 3) ||
      !object(value['uploads'])) return false;
  const { id, phase, hash, principal, proofHash, containerSlot, uploads, attempt, result } = value;
  if (principal !== undefined && !digest(principal)) return false;
  if (proofHash !== undefined && !digest(proofHash)) return false;
  if (containerSlot !== undefined && (!integer(containerSlot, capacity - 1) || !principal)) return false;
  if (phase === "cleaned") {
    return hash === "" && Object.keys(uploads).length === 0 && attempt === undefined && result === undefined;
  }
  if (!digest(hash) || (principal === undefined) !== (proofHash === undefined)) return false;
  const expected = value['mode'] === 2 ? slots.slice(1) : slots;
  if (Object.keys(uploads).length !== expected.length) return false;
  for (const key of expected) {
    const upload = uploads[key];
    if (!validUpload(upload, id + "/inputs/" + key + "/")) return false;
    if (phase !== "uploading" && phase !== "cancelled" && !upload.stored) return false;
  }
  if (attempt !== undefined && (!object(attempt) || typeof attempt['id'] !== "string" ||
      !jobIdFormat.test(attempt['id']) || !integer(attempt['until']))) return false;
  if (phase === "ready") {
    return attempt !== undefined && object(result) && integer(result['bytes'], RESULT_LIMIT) &&
      result['key'] === id + "/results/" + attempt['id'];
  }
  if (result !== undefined) return false;
  if (phase === "failed" || phase === "running") return attempt !== undefined;
  return phase === "cancelled" || ((phase === "uploading" || phase === "queued") && attempt === undefined);
}

export function readJob(row: JobRow, capacity: number): Job {
  const value: unknown = JSON.parse(row.record);
  if (!matches(value, row, capacity)) throw new Error("Invalid stored comparison");
  return value;
}

export function sameInputs(job: Job, mode: Mode, sizes: Partial<Record<Slot, number>>) {
  return mode === job.mode && Object.keys(sizes).length === mode &&
    slots.every(slot => job.uploads[slot]?.bytes === sizes[slot]);
}
