import { publishInput } from "../src/io.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {acceptResult, acceptUpload, cancel, claim, INPUT_LIMIT, IO_TIMEOUT, manifest, newJob, permitUpload, queue, view} from "../src/state.ts";

test("each separate input can use the 40 MB budget without accepting unknown slots", () => {
  assert.ok(manifest(3, {base: INPUT_LIMIT, left: INPUT_LIMIT, right: INPUT_LIMIT}));
  assert.equal(manifest(3, {base: INPUT_LIMIT + 1, left: 0, right: 0}), null);
  assert.equal(manifest(2, {base: 0, left: 0}), null);
  assert.equal(manifest(2, {left: -1, right: 10}), null);
});

test("a late upload cannot publish abandoned input after cancellation or replacement", () => {
  const job = newJob("job", "hash", 2, {left: 1, right: 1}, 0);
  const first = permitUpload(job, "left", "a", 1);
  assert.equal(permitUpload(job, "left", "overlap", 2), undefined);
  const second = permitUpload(job, "left", "b", IO_TIMEOUT + 1);
  assert.notEqual(first.key, second.key);
  assert.equal(acceptUpload(job, "left", first.key, IO_TIMEOUT + 2), false);
  cancel(job, IO_TIMEOUT + 3);
  assert.equal(acceptUpload(job, "left", second.key, IO_TIMEOUT + 4), false);
  assert.equal(permitUpload(job, "right", "c", IO_TIMEOUT + 5), undefined);
  assert.equal(queue(job, IO_TIMEOUT + 5), false);
});

test("only the current attempt can publish and cancellation hides the result", () => {
  const job = newJob("job", "hash", 2, {left: 0, right: 0}, 0);
  assert.equal(queue(job, 0), false);
  for (const slot of ["left", "right"]) {
    assert.equal(acceptUpload(job, slot, permitUpload(job, slot, slot, 1).key, 2), true);
  }
  assert.equal(queue(job, 3), true);
  assert.equal(queue(job, 3), true);
  assert.equal(claim(job, "a", 3), true);
  assert.equal(claim(job, "retry", 4), false);
  assert.equal(claim(job, "b", IO_TIMEOUT + 4), true);
  assert.equal(acceptResult(job, "a", 0, IO_TIMEOUT + 5), false);
  assert.equal(acceptResult(job, "b", 0, IO_TIMEOUT + 5), true);
  assert.equal(view(job, IO_TIMEOUT + 6).resultBytes, 0);
  cancel(job, IO_TIMEOUT + 7);
  assert.equal(view(job, IO_TIMEOUT + 8).resultBytes, undefined);
  assert.equal(acceptResult(job, "b", 0, IO_TIMEOUT + 9), false);
});

test("a lost commit response does not delete a possibly published input", async () => {
  const removes = [];
  const remove = async () => { removes.push("deleted"); };
  await assert.rejects(publishInput(remove, async () => { throw new Error("lost response"); }), /lost response/);
  assert.deepEqual(removes, []);
  assert.equal(await publishInput(remove, async () => false), false);
  assert.deepEqual(removes, ["deleted"]);
});

test("status exposes only public fields and hides results at the exact expiry boundary", () => {
  const job = newJob("job", "private-capability-hash", 2, { left: 1, right: 1 }, 0);
  job.principal = "private-network";
  job.proofHash = "private-proof";
  for (const slot of ["left", "right"]) {
    const lease = permitUpload(job, slot, "private-path", 1);
    assert.ok(acceptUpload(job, slot, lease.key, 2));
  }
  assert.ok(queue(job, 3));
  assert.ok(claim(job, "private-attempt", 4));
  assert.ok(acceptResult(job, "private-attempt", 16, 5));
  assert.deepEqual(view(job, job.expires - 1), {
    id: "job", mode: 2, phase: "ready", expiresAt: job.expires,
    uploaded: ["left", "right"], resultBytes: 16,
  });
  const expired = view(job, job.expires);
  assert.equal(expired.phase, "expired");
  assert.equal(expired.resultBytes, undefined);
  assert.doesNotMatch(JSON.stringify(expired), /private/);
  assert.equal(queue(job, job.expires), false);
});
