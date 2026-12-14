import assert from "node:assert/strict";
import test from "node:test";
import { readJob, sameInputs } from "../src/job-record.ts";
import {
  acceptResult, acceptUpload, cancel, claim, fail, newJob, permitUpload, queue, INPUT_LIMIT, RESULT_LIMIT,
} from "../src/state.ts";

const now = 1000;
const id = crypto.randomUUID();
const hash = "a".repeat(64);
const sizes = { left: 0, right: INPUT_LIMIT };
const initial = () => newJob(id, hash, 2, sizes, now);
const row = job => ({ id, created: now, phase: job.phase, record: JSON.stringify(job) });
const roundTrip = job => assert.deepEqual(readJob(row(job), 4), job);
const invalid = job => assert.throws(() => readJob(row(job), 4), /Invalid stored comparison/);

test("original, quota-aware and slotted jobs retain input identity", () => {
  const job = initial();
  roundTrip(job);
  assert.equal(sameInputs(job, 2, sizes), true);
  assert.equal(sameInputs(job, 3, sizes), false);
  assert.equal(sameInputs(job, 2, { ...sizes, left: 1 }), false);
  assert.equal(sameInputs(job, 2, { ...sizes, base: 0 }), false);
  Object.assign(job, { principal: "b".repeat(64), proofHash: "c".repeat(64) });
  roundTrip(job);
  job.containerSlot = 3;
  roundTrip(job);
  const cleaned = { ...job, phase: "cleaned", hash: "", uploads: {} };
  roundTrip(cleaned);
  delete cleaned.proofHash;
  roundTrip(cleaned);
  assert.equal(sameInputs(cleaned, 2, sizes), false);
});

test("a cancelled upload, queued comparison, retry and terminal records all round trip", () => {
  const job = newJob(id, hash, 3, { base: 1, ...sizes }, now);
  for (const slot of ["base", "left", "right"]) {
    const lease = permitUpload(job, slot, crypto.randomUUID(), now);
    roundTrip(job);
    const cancelled = structuredClone(job);
    cancel(cancelled, now);
    roundTrip(cancelled);
    assert.ok(acceptUpload(job, slot, lease.key, now));
  }
  assert.ok(queue(job, now));
  roundTrip(job);
  const first = crypto.randomUUID();
  assert.ok(claim(job, first, now));
  roundTrip(job);
  const later = job.attempt.until;
  const retry = crypto.randomUUID();
  assert.ok(claim(job, retry, later));
  const failed = structuredClone(job);
  assert.ok(fail(failed, retry, later));
  roundTrip(failed);
  assert.ok(acceptResult(job, retry, RESULT_LIMIT, later));
  roundTrip(job);
  invalid({ ...job, result: { ...job.result, key: id + "/results/" + first } });
  invalid({ ...job, result: { ...job.result, bytes: RESULT_LIMIT + 1 } });
  invalid({ ...job, attempt: undefined });
  cancel(job, later);
  roundTrip(job);
});

test("damage is distinct from a missing job and cannot redirect cleanup or reuse a lease", () => {
  const job = initial();
  for (const patch of [{ id: crypto.randomUUID() }, { phase: "queued" }, { created: now + 1 },
    { record: "null" }, { record: "{" }, { record: "[]" }]) {
    assert.throws(() => readJob({ ...row(job), ...patch }, 4));
  }
  for (const patch of [{ phase: "queued" }, { phase: "cleaned" }, { hash: "" }, { principal: hash },
    { mode: 3 }, { expires: job.expires + 1 }, { containerSlot: 1 },
    { principal: hash, proofHash: hash, containerSlot: 4 }, { uploads: {} }]) {
    invalid({ ...job, ...patch });
  }
  const lease = permitUpload(job, "left", crypto.randomUUID(), now);
  for (const patch of [{ attempts: 3 }, { bytes: -1 }, { stored: lease.key },
    { lease: { ...lease, key: lease.key.replace("left", "right") } },
    { lease: { ...lease, key: lease.key.replace(id, crypto.randomUUID()) } }]) {
    invalid({ ...job, uploads: { ...job.uploads, left: { ...job.uploads.left, ...patch } } });
  }
});
