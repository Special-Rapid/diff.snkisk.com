import assert from "node:assert/strict";
import test from "node:test";
import { readProof, readCacheState, cacheChanged } from "../src/messages.ts";
import { requestRanges } from "../src/assist.ts";

test("only the matching channel can complete the pending check", () => {
  const event = { type: "cloud-check-ok", channel: "selected", proof: "test" };
  for (const input of [null, true, "", [], {}, { ...event, channel: "other" }]) {
    assert.equal(readProof(input, "selected"), null);
  }
  assert.equal(readProof({ ...event, channel: "" }, ""), null);
  for (const proof of [undefined, {}, 1, [], "x".repeat(2049)]) {
    assert.equal(readProof({ ...event, proof }, "selected"), "");
  }
  assert.equal(readProof({ ...event, type: "cloud-check-expired" }, "selected"), "");
  const limit = "x".repeat(2048);
  assert.equal(readProof({ ...event, proof: limit }, "selected"), limit);
});

test("a broken cache reply cannot claim offline availability", () => {
  const cached = { available: false, retained: true, version: "one" };
  for (const value of [undefined, false, [], null, {}, { error: true }, { ...cached, error: true },
    { ...cached, available: "false" }, { ...cached, disabled: "false" },
    { ...cached, version: 1 }, { ...cached, retained: 0 }]) {
    assert.equal(readCacheState(value), null);
    assert.equal(cacheChanged(value), false);
  }
  assert.deepEqual(readCacheState({ ...cached, extra: "unused" }), cached);
  for (const disabled of [true, false]) {
    assert.deepEqual(readCacheState({ ...cached, disabled }), { ...cached, disabled });
  }
  assert.equal(cacheChanged({ type: "diff-cache-changed" }), true);
});

test("invalid reservation JSON never authorizes an upload", async (t) => {
  for (const body of ["{", "null", "[]", "false", "{}", '{"ticket":42}', '{"ticket":"bad"}']) {
    const send = t.mock.method(globalThis, "fetch", async () => new Response(body));
    const started = t.mock.fn();
    await assert.rejects(requestRanges(new Uint8Array(18), "test", new AbortController().signal, started));
    assert.equal(send.mock.callCount(), 1);
    assert.equal(started.mock.callCount(), 0);
    send.mock.restore();
  }
});
