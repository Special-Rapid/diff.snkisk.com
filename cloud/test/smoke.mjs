import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const origin = "http://127.0.0.1:19838";
const post = (path, headers, body) => fetch(origin + "/api/v1/" + path, {
  method: "POST", headers: { Origin: origin, "X-Diff-Consent": "line-ids-v1", ...headers }, body,
});
const body = Buffer.from("\x00\x00\x00\x0e000000\n000001\n000000\n000002\n");
const compare = (ticket) => post("compare", { "X-Ticket": ticket, "Content-Type": "application/octet-stream" }, body);
if (process.argv[3] === "restart") {
  assert.equal((await compare(readFileSync(process.argv[2], "utf8"))).status, 403);
  assert.equal((await post("reserve", { "X-Proof": "fixture-one" })).status, 429);
  console.log("Spent ticket survives restart");
  process.exit(0);
}
const reserve = () => post("reserve", { "X-Proof": "fixture-one" });
assert.equal((await post("reserve", { "X-Proof": "bad" })).status, 403);
assert.equal((await post("reserve", { "X-Diff-Consent": "" })).status, 403);
const attempts = await Promise.all([reserve(), reserve()]);
assert.deepEqual(attempts.map(r => r.status).sort(), [200, 429]);
const { ticket } = await attempts.find(r => r.ok).json();
writeFileSync(process.argv[2], ticket, { mode: 0o600 });
const results = await Promise.all([compare(ticket), compare(ticket)]);
assert.deepEqual(results.map(r => r.status).sort(), [200, 403]);
const success = results.find(r => r.ok);
assert.equal(success.headers.get("cache-control"), "no-store");
assert.deepEqual(Array.from(new Uint32Array(await success.arrayBuffer())), [7, 14, 7, 14]);
console.log("Reservation, single use and WASM comparison passed");

const another = (i, proof) => post("reserve", { "X-Proof": proof, "X-Fixture": String(i) });
assert.equal((await another(2, "fixture-one")).status, 429);
assert.equal((await another(1, "fixture-other")).status, 429);
for (const i of [2, 3, 4]) assert.equal((await another(i, "fixture-" + i)).status, 200);
assert.equal((await another(5, "fixture-5")).status, 429);
console.log("Replay, network and global limits passed");
