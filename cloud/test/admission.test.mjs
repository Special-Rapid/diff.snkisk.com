import assert from "node:assert/strict";
import test from "node:test";
import { admissionConfigured, networkKey, originsConfigured, verifyVisitor } from "../src/admission.ts";

test("remote verification binds success to the host and purpose", async () => {
  const response = (proof) => async () => Response.json(proof);
  const checked = (proof) => verifyVisitor("fixture-proof", "job", "diff.example", "fixture", response(proof));
  assert.equal(await checked({ success: true, hostname: "diff.example", action: "diff_admit" }), true);
  assert.equal(await checked({ success: true, hostname: "other.example", action: "diff_admit" }), false);
  assert.equal(await checked({ success: true, hostname: "diff.example", action: "login" }), false);
  assert.equal(await checked({ success: false, hostname: "diff.example", action: "diff_admit" }), false);
  assert.equal(await verifyVisitor("fixture-proof", "job", "diff.example", "fixture", async () => {
    throw new Error("unavailable");
  }), false);
  assert.equal(admissionConfigured({ TURNSTILE_SITEKEY: "fixture-key", TURNSTILE_SECRET: "fixture" }), false);
});

test("the same IPv6 network is bounded even when individual addresses change", async () => {
  const salt = "local-test-only-value";
  assert.equal(await networkKey("2001:db8:1:0::10", salt), await networkKey("2001:0DB8:1::a5", salt));
  assert.notEqual(await networkKey("2001:db8:1:1::10", salt), await networkKey("2001:db8:1::a5", salt));
});


test("verification requires a separate hostname", () => {
  assert.equal(originsConfigured({ APP_ORIGIN: "https://diff.example", TURNSTILE_ORIGIN: "https://diff.example:8443" }), false);
  assert.equal(originsConfigured({ APP_ORIGIN: "https://diff.example", TURNSTILE_ORIGIN: "https://verify.diff.example" }), true);
  assert.equal(originsConfigured({ APP_ORIGIN: "https://diff.example", TURNSTILE_ORIGIN: "http://verify.diff.example" }), false);
});

test("Siteverify rejects redirects without forwarding the verification request", async () => {
  let redirect;
  const result = await verifyVisitor("fixture", "job", "diff.example", "fixture", async (_, options) => {
    redirect = options.redirect;
    return new Response(null, { status: 307, headers: { Location: "https://other.example/" } });
  });
  assert.equal(redirect, "manual");
  assert.equal(result, false);
});
