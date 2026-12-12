import assert from "node:assert/strict";
import test from "node:test";
import { pair, maxSize, readPairBody } from "../src/protocol.ts";

function payload(a, b) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(a.length);
  return Buffer.concat([prefix, Buffer.from(a), Buffer.from(b)]);
}

test("only canonical job-local identifiers, two complete sides and bounded lengths", () => {
  const row = "000000\n";
  const full = payload(row.repeat(65536), row.repeat(65536));
  assert.equal(full.length, maxSize);
  assert.deepEqual(pair(full).map(x => x.length), [458752, 458752]);
  for (const bad of ["", "000002\n", "00000a\n", "000000!", "00000g\n", "00\n", row.repeat(65537)]) {
    assert.equal(pair(payload(row, bad)), null);
    assert.equal(pair(payload(bad, row)), null);
  }
  assert.equal(pair(Buffer.alloc(3)), null);
  full.writeUInt32BE(0xffffffff);
  assert.equal(pair(full), null);
});

test("stop stalled, expired, oversized or truncated streams", async () => {
  let cancelled = false;
  const stalled = new ReadableStream({ cancel() { cancelled = true; } });
  assert.equal(await readPairBody(stalled, 18, Date.now() + 25), null);
  assert.equal(cancelled, true);
  const stream = (n) => new Blob([new Uint8Array(n)]).stream();
  assert.equal(await readPairBody(stream(18), 18, Date.now() - 1), null);
  assert.equal(await readPairBody(stream(19), 18, Date.now() + 1000), null);
  assert.equal(await readPairBody(stream(17), 18, Date.now() + 1000), null);
  assert.equal((await readPairBody(stream(18), 18, Date.now() + 1000)).length, 18);
});
