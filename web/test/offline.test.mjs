import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const origin = "https://diff.example";
const manifest = {
  version: "a".repeat(24),
  assets: {
    "/assets/diff_wasm_bg-old.wasm": createHash("sha256").update("wasm").digest("hex"),
    "/": createHash("sha256").update("html").digest("hex"),
  },
};
const template = await readFile(new URL("../offline/service-worker.js", import.meta.url), "utf8");

function worker(fetchAsset, build = manifest, storage = new Map([["unrelated", new Map()]])) {
  const listeners = new Map();
  let matches = 0;
  runInNewContext(template.replace("/* BUILD_MANIFEST */", "const BUILD = " + JSON.stringify(build) + ";"), {
    Request, Response, URL, Uint8Array, crypto: webcrypto,
    fetch: fetchAsset,
    self: {
      location: { origin },
      clients: { matchAll: async () => [] },
      addEventListener: (name, callback) => listeners.set(name, callback),
    },
    caches: {
      async match(request, { cacheName }) { matches++; return storage.get(cacheName)?.get(request.url)?.clone(); },
      async open(name) {
        if (!storage.has(name)) storage.set(name, new Map());
        return { async put(request, response) { storage.get(name).set(request.url, response); } };
      },
      async keys() { return [...storage.keys()]; },
      async delete(name) { return storage.delete(name); },
    },
  });

  return {
    storage,
    get matches() { return matches; },
    message(action, version = build.version) {
      return new Promise((resolve, reject) => listeners.get("message")({
        data: { action, version },
        ports: [{ postMessage: resolve }],
        waitUntil: (work) => { void work.catch(reject); },
      }));
    },
    route(path, method = "GET", mode = "same-origin") {
      let reply;
      listeners.get("fetch")({
        request: { url: new URL(path, origin).href, method, mode },
        respondWith: (value) => { reply = value; },
      });
      return reply;
    },
  };
}

test("conflicting prepare and removal run in order without recreating data", async () => {
  let begin;
  let release;
  const started = new Promise((resolve) => { begin = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const harness = worker(async (request) => {
    if (!request.url.endsWith(".wasm")) return new Response("html");
    begin();
    await blocked;
    return new Response("wasm");
  });

  const prepare = harness.message("prepare");
  await started;
  const remove = harness.message("remove");
  release();
  assert.equal((await prepare).available, true);
  assert.equal((await remove).available, false);
  assert.deepEqual([...harness.storage.keys()], ["unrelated", "diff-offline-disabled"]);
  assert.equal((await harness.message("status")).available, false);
});

test("asset mismatches leave no ready cache and requests stay within the allowlist", async () => {
  const bad = worker(async () => new Response("html"));
  assert.equal((await bad.message("prepare")).error, true);
  assert.deepEqual([...bad.storage.keys()], ["unrelated"]);

  const good = worker(async (request) => new Response(request.url.endsWith(".wasm") ? "wasm" : "html"));
  assert.equal((await good.message("prepare")).available, true);
  for (const [path, method] of [
    ["/api/jobs", "GET"], ["/api/jobs", "POST"], ["/?private=sample", "GET"],
    ["/assets/unknown.js", "GET"], ["/.diff-shell-manifest", "GET"], ["https://external.example/asset.js", "GET"],
  ]) {
    assert.equal(good.route(path, method), undefined);
  }
  assert.equal(await (await good.route("/", "GET", "navigate")).text(), "html");
  assert.equal(await (await good.route("/assets/diff_wasm_bg-old.wasm")).text(), "wasm");
});

test("a new worker starts the complete prepared version when the network is unavailable", async () => {
  const assetBody = (request) => new Response(request.url.endsWith(".wasm") ? "wasm" : "html");
  const old = worker(assetBody);
  assert.equal((await old.message("prepare")).available, true);
  const nextBuild = {
    version: "b".repeat(24),
    assets: {
      "/": createHash("sha256").update("new html").digest("hex"),
      "/assets/diff_wasm_bg-new.wasm": createHash("sha256").update("new wasm").digest("hex"),
    },
  };
  let online = false;
  const next = worker(async (request) => {
    if (!online) throw new Error("offline");
    return new Response(request.url.endsWith(".wasm") ? "new wasm" : "new html");
  }, nextBuild, old.storage);

  const unprepared = await next.message("status");
  assert.equal(unprepared.available, false);
  assert.equal(unprepared.retained, true);
  assert.equal((await next.message("status", manifest.version)).available, true);
  assert.equal(await (await next.route("/", "GET", "navigate")).text(), "html");
  assert.equal(await (await next.route("/assets/diff_wasm_bg-old.wasm")).text(), "wasm");
  await assert.rejects(next.route("/assets/diff_wasm_bg-new.wasm"), /offline/);

  online = true;
  assert.equal(await (await next.route("/", "GET", "navigate")).text(), "new html");
  assert.equal((await next.message("prepare")).available, true);
  online = false;
  assert.equal(await (await next.route("/", "GET", "navigate")).text(), "new html");
  assert.equal(await (await next.route("/assets/diff_wasm_bg-new.wasm")).text(), "new wasm");

  await next.message("remove");
  await assert.rejects(next.route("/", "GET", "navigate"), /offline/);
});

test("automatic preparation respects removal across tabs and worker restarts", async () => {
  const requests = [];
  const fetchAsset = async request => {
    requests.push([new URL(request.url).pathname, request.cache]);
    return new Response(request.url.endsWith(".wasm") ? "wasm" : "html");
  };
  const first = worker(fetchAsset);
  assert.equal((await first.message("auto")).available, true);
  assert.deepEqual(requests, [["/assets/diff_wasm_bg-old.wasm", "default"], ["/", "no-cache"]]);
  const remove = first.message("remove");
  const delayed = first.message("auto");
  assert.equal((await remove).retained, false);
  assert.equal((await delayed).disabled, true);
  const next = worker(fetchAsset, manifest, first.storage);
  assert.equal((await next.message("auto")).available, false);
  assert.equal(requests.length, 2);
  assert.equal((await next.message("prepare")).disabled, false);
  assert.equal((await next.message("auto")).available, true);
  assert.equal(requests.length, 4);
});

test("failed automatic verification is retryable and cannot publish a partial shell", async () => {
  let broken = true;
  const page = worker(async request =>
    new Response(!broken && request.url.endsWith(".wasm") ? "wasm" : "html"));
  assert.equal((await page.message("auto")).error, true);
  assert.equal((await page.message("status")).available, false);
  broken = false;
  assert.equal((await page.message("auto")).available, true);
  assert.equal(page.route("/api/cloud/check"), undefined);
  assert.equal(page.route("/cloud-check.js"), undefined);
  page.storage.get("diff-shell-" + manifest.version).delete(origin + "/.diff-shell-manifest");
  await assert.rejects(worker(async () => { throw Error("offline"); }, manifest, page.storage)
    .route("/assets/diff_wasm_bg-old.wasm"), /offline/);
});

test("prepared subresources require only a commit marker and their own cache entry", async () => {
  const page = worker(async request => new Response(request.url.endsWith(".wasm") ? "wasm" : "html"));
  assert.ok((await page.message("auto")).available);
  const before = page.matches;
  assert.equal(await (await page.route("/assets/diff_wasm_bg-old.wasm")).text(), "wasm");
  assert.equal(page.matches - before, 2);
});

test("automatic downloads are bounded and cover the last partial batch", async () => {
  const assets = { "/": manifest.assets["/"] };
  for (let i = 0; i < 6; i++) assets["/assets/file-" + i + ".js"] = manifest.assets["/"];
  let active = 0, peak = 0, count = 0;
  const page = worker(async () => {
    count++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return new Response("html");
  }, { ...manifest, assets });
  assert.ok((await page.message("auto")).available);
  assert.equal(count, 7);
  assert.equal(peak, 3);
});
