import assert from "node:assert/strict";
import test from "node:test";
import { requestRanges, verificationFor } from "../src/assist.ts";

const payload = new Uint8Array(18);
const ticket = "00000000-0000-0000-0000-000000000000";

test("admission refusal or cancellation never submits IDs", async (t) => {
  for (const denied of [true, false]) {
    const controller = new AbortController();
    const send = t.mock.method(globalThis, "fetch", async (path, options) => {
      assert.equal(path, "/api/v1/reserve");
      assert.equal(options.body, undefined);
      if (denied) return new Response(null, { status: 429 });
      controller.abort();
      return Response.json({ ticket });
    });
    const started = t.mock.fn();
    await assert.rejects(requestRanges(payload, "proof", controller.signal, started));
    assert.equal(send.mock.callCount(), 1);
    assert.equal(started.mock.callCount(), 0);
    send.mock.restore();
  }
});

test("admission precedes a single bounded upload and failures are never retried", async (t) => {
  for (const length of [0, 16, 17, 1048577]) {
    const send = t.mock.method(globalThis, "fetch", async (path, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      if (path === "/api/v1/reserve") return Response.json({ ticket });
      assert.equal(path, "/api/v1/compare");
      assert.equal(options.headers["X-Ticket"], ticket);
      assert.equal(options.body, payload);
      return new Response(new Uint8Array(length), { headers: { "Content-Type": "application/octet-stream" } });
    });
    const started = t.mock.fn();
    const request = requestRanges(payload, "proof", new AbortController().signal, started);
    if (length > 16) await assert.rejects(request, /Invalid size/);
    else assert.equal((await request).length, length / 4);
    assert.equal(send.mock.callCount(), 2);
    assert.equal(started.mock.callCount(), 1);
    send.mock.restore();
  }
});

test("unknown origins never use production verification", () => {
  assert.equal(verificationFor("https://diff.snkisk.com"), "https://verify.diff.snkisk.com");
  assert.equal(verificationFor("https://staging.diff.snkisk.com"), "https://verify-staging.diff.snkisk.com");
  assert.equal(verificationFor("http://127.0.0.1:19838"), "http://localhost:19838");
  for (const origin of ["http://localhost:19838", "https://example.com", "http://diff.snkisk.com",
    "https://diff.snkisk.com:8443", "https://diff.snkisk.com.example.org"]) {
    assert.equal(verificationFor(origin), null);
  }
});
