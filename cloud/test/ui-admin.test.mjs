import test from "node:test";
import assert from "node:assert/strict";
import { dashboard } from "../scripts/ui-admin.mjs";

test("loopback dashboard serializes commands and distinguishes propagation", async t => {
  let saved = "random", writes = 0;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const app = dashboard(async mode => {
    if (mode) {
      writes++;
      started.resolve();
      await release.promise;
      saved = mode;
    }
    return saved;
  }, async () => "random");
  await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const url = "http://127.0.0.1:" + app.address().port;
  const host = "127.0.0.1:19872";
  const { request } = await import("node:http");
  const send = (path, headers = {}) => new Promise((resolve,reject) => {
    request(url + path, {method: path === "/" ? "GET" : "POST", headers: {host,...headers}}, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({code:res.statusCode,body}));
    }).on("error",reject).end();
  });
  assert.equal((await send("/", {host:"invalid"})).code,403);
  const token = (await send("/")).body.match(/nonce="([a-f0-9]+)"/)[1];
  const valid = {origin:"http://" + host,"x-admin":token};
  assert.equal((await send("/classic")).code,403);
  assert.equal((await send("/classic",{...valid,origin:"null"})).code,403);
  assert.equal((await send("/unexpected",valid)).code,400);
  const pending = send("/split",valid);
  await started.promise;
  assert.equal((await send("/classic",valid)).code,409);
  release.resolve();
  assert.deepEqual(JSON.parse((await pending).body),{saved:"split",live:"random"});
  assert.equal(writes,1);
  const fresh = await send("/per-load",valid);
  assert.deepEqual(JSON.parse(fresh.body),{saved:"per-load",live:"random"});
  assert.equal(writes,2);
});
