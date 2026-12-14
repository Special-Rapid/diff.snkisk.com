import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// Run against a fresh, local Wrangler instance with Cloud processing enabled.
const origin = "http://127.0.0.1:" + (process.argv[2] ?? "19823");
const root = origin + "/api/jobs";
let fixtureNetwork = 0;

async function request(url, token, method = "GET", body, requestOrigin = origin) {
  const headers = {
    Authorization: "Bearer " + token,
    "X-Fixture": String(fixtureNetwork),
  };
  if (method !== "GET") headers.Origin = requestOrigin;
  return fetch(url, { method, body, headers, signal: AbortSignal.timeout(60000) });
}

const buffers = (values) => Object.fromEntries(
  Object.entries(values).map(([key, value]) => [key, Buffer.from(value)]),
);

async function compare(mode, input, expected, confirmGates = false) {
  fixtureNetwork += 1;
  const id = randomUUID();
  const token = randomBytes(32).toString("hex");
  const wrongToken = randomBytes(32).toString("hex");
  const url = root + "/" + id;
  const sizes = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, value.length]));
  try {
    if (confirmGates) {
      assert.equal((await request(root, token, "POST", JSON.stringify({ id, mode, sizes }))).status, 400);
      assert.equal((await request(root, token, "POST", JSON.stringify({ id, mode, sizes, consent: true }),
        "https://invalid.example")).status, 403);
    }
    if (confirmGates) {
      assert.equal((await request(root, token, "POST", JSON.stringify({ id, mode, sizes, consent: true }))).status, 403);
    }
    const admitted = JSON.stringify({ id, mode, sizes, consent: true, proof: "fixture-" + id });
    assert.equal((await request(root, token, "POST", admitted)).status, 201);
    if (confirmGates) {
      assert.equal((await request(root, token, "POST", admitted)).status, 201);
      assert.equal((await request(url + "/status", wrongToken)).status, 404);
      const lineReservation = await fetch(origin + "/api/v1/reserve", {
        method: "POST",
        headers: {
          Origin: origin, "X-Fixture": String(fixtureNetwork), "X-Diff-Consent": "line-ids-v1",
          "X-Proof": "fixture-" + randomUUID(),
        },
      });
      assert.equal(lineReservation.status, 429, "Both APIs must share the network quota");
      const differentId = randomUUID();
      const reusedProof = JSON.stringify({ id: differentId, mode, sizes, consent: true, proof: "fixture-" + id });
      assert.equal((await request(root, wrongToken, "POST", reusedProof)).status, 429);
      const sameNetwork = JSON.stringify({
        id: differentId, mode, sizes, consent: true, proof: "fixture-" + differentId,
      });
      assert.equal((await request(root, wrongToken, "POST", sameNetwork)).status, 429);
    }
    for (const [slot, value] of Object.entries(input)) {
      assert.equal((await request(url + "/inputs/" + slot, token, "PUT", value)).status, 204);
    }
    assert.equal((await request(url + "/compare", token, "POST")).status, 202);
    if (confirmGates) assert.equal((await request(url + "/compare", token, "POST")).status, 202);

    const end = Date.now() + 140000;
    let ready = false;
    while (Date.now() < end) {
      const answer = await request(url + "/status", token);
      const view = await answer.json();
      if (view.phase === "ready") { ready = true; break; }
      assert.ok(["queued", "running"].includes(view.phase), JSON.stringify(view));
      await new Promise((resolve) => setTimeout(resolve, 1800));
    }
    assert.ok(ready, "Cloud comparison did not finish");

    const result = await request(url + "/result", token);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(Array.from(new Uint32Array(await result.arrayBuffer())), expected);
    if (confirmGates) assert.equal((await request(url + "/result", wrongToken)).status, 404);
  } finally {
    assert.equal((await request(url + "/cancel", token, "POST")).status, 200);
    assert.equal((await request(url + "/result", token)).status, 404);
    if (confirmGates) {
      const other = randomUUID();
      const body = JSON.stringify({ id: other, mode, sizes, consent: true, proof: "fixture-" + other });
      assert.equal((await request(root, wrongToken, "POST", body)).status, 429);
    }
  }
}

assert.equal((await (await fetch(origin + "/api/cloud/status")).json()).enabled, true);
await compare(2, buffers({ left: "a\nb\n", right: "a\nc\n" }), [2, 4, 2, 4], true);
await compare(2, buffers({ left: "", right: "" }), []);
await compare(3, buffers({ base: "a\nb\nc\n", left: "A\nb\nc\n", right: "a\nb\nC\n" }), [
  16, 0, 2, 0, 2, 4, 6, 4, 6,
]);
if (process.argv.includes("--large")) {
  const length = 9_999_999;
  const emoji = "😀".repeat(length);
  await compare(3, buffers({ base: emoji + "A", left: emoji + "B", right: emoji + "C" }), [
    16, 0, 39_999_997, 0, 39_999_997, 0, 39_999_997, 0, 39_999_997,
  ]);
}
console.log("Cloud comparison verified for two-way, zero-length, and three-way inputs.");
