export const INPUT_LIMIT = 40_000_000;
export const RESULT_LIMIT = 64 * 1024 * 1024;
export const JOB_LIFETIME = 15 * 60_000;
export const IO_TIMEOUT = 60_000;
export const CLEANUP_GRACE = 2 * IO_TIMEOUT;
export const slots = ["base", "left", "right"] as const;
export type Slot = typeof slots[number];
export type Mode = 2 | 3;
export type Phase = "uploading" | "queued" | "running" | "ready" | "cancelled" | "failed" | "cleaned";

export interface Upload {
  bytes: number;
  attempts?: number;
  lease?: { key: string; until: number };
  stored?: string;
}

export interface Job {
  id: string;
  hash: string;
  containerSlot?: number;
  principal?: string;
  proofHash?: string;
  mode: Mode;
  phase: Phase;
  created: number;
  expires: number;
  retireAfter: number;
  uploads: Partial<Record<Slot, Upload>>;
  attempt?: { id: string; until: number };
  result?: { key: string; bytes: number };
}

export function manifest(mode: unknown, sizes: unknown): { mode: Mode; sizes: Partial<Record<Slot, number>> } | null {
  if ((mode !== 2 && mode !== 3) || !sizes || typeof sizes !== "object") return null;
  const entries = Object.entries(sizes);
  const allowed = mode === 2 ? ["left", "right"] : slots;
  if (entries.length !== allowed.length) return null;
  for (const [name, size] of entries) {
    if (!allowed.some((slot) => slot === name) || !Number.isSafeInteger(size) || size < 0 || size > INPUT_LIMIT) {
      return null;
    }
  }
  return { mode, sizes };
}

export function newJob(
  id: string, hash: string, mode: Mode, sizes: Partial<Record<Slot, number>>, now: number,
): Job {
  return {
    id, hash, mode, phase: "uploading", created: now, expires: now + JOB_LIFETIME,
    retireAfter: now + JOB_LIFETIME + CLEANUP_GRACE,
    uploads: Object.fromEntries(Object.entries(sizes).map(([slot, bytes]) => [slot, { bytes }])),
  };
}

export function permitUpload(job: Job, slot: Slot, nonce: string, now: number): Upload["lease"] {
  const upload = job.uploads[slot];
  if (job.phase !== "uploading" || job.expires <= now || !upload || upload.stored) return;
  if ((upload.attempts ?? 0) >= 2 || (upload.lease && upload.lease.until > now)) return;
  upload.attempts = (upload.attempts ?? 0) + 1;
  const lease = { key: job.id + "/inputs/" + slot + "/" + nonce, until: now + IO_TIMEOUT };
  upload.lease = lease;
  return lease;
}

export function acceptUpload(job: Job, slot: Slot, key: string, now: number): boolean {
  const upload = job.uploads[slot];
  if (!upload || job.phase !== "uploading" || job.expires <= now) return false;
  if (upload.lease?.key !== key || upload.lease.until <= now) return false;
  upload.stored = key;
  delete upload.lease;
  return true;
}

export function queue(job: Job, now: number): boolean {
  if (job.expires <= now) return false;
  if (["queued", "running", "ready"].includes(job.phase)) return true;
  if (job.phase !== "uploading" || Object.values(job.uploads).some((upload) => !upload.stored)) return false;
  job.phase = "queued";
  return true;
}

export function claim(job: Job, nonce: string, now: number): boolean {
  if (job.expires <= now || job.result) return false;
  if (job.phase !== "queued" && !(job.phase === "running" && job.attempt && job.attempt.until <= now)) {
    return false;
  }
  job.phase = "running";
  job.attempt = { id: nonce, until: now + IO_TIMEOUT };
  return true;
}

export function acceptResult(job: Job, nonce: string, bytes: number, now: number): boolean {
  if (job.phase !== "running" || job.attempt?.id !== nonce || job.attempt.until <= now
    || job.expires <= now || bytes < 0 || bytes > RESULT_LIMIT) return false;
  job.result = { key: job.id + "/results/" + nonce, bytes };
  job.phase = "ready";
  return true;
}

export function cancel(job: Job, now: number): void {
  if (job.phase === "cancelled" || job.phase === "failed" || job.phase === "cleaned") return;
  job.phase = "cancelled";
  job.retireAfter = now + CLEANUP_GRACE;
  delete job.result;
}

export function fail(job: Job, nonce: string, now: number): boolean {
  if (job.phase !== "running" || job.attempt?.id !== nonce) return false;
  job.phase = "failed";
  job.retireAfter = now + CLEANUP_GRACE;
  return true;
}

export function view(job: Job, now: number) {
  const phase = job.expires <= now || job.phase === "cleaned" ? "expired" : job.phase;
  return {
    id: job.id, mode: job.mode, phase,
    expiresAt: job.expires,
    uploaded: Object.entries(job.uploads).filter(([, upload]) => upload.stored).map(([slot]) => slot),
    resultBytes: phase === "ready" ? job.result?.bytes : undefined,
  };
}
