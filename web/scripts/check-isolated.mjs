import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../isolated/dist/", import.meta.url);
assert.deepEqual((await readdir(root)).sort(), ["assets", "index.html"]);
const assets = await readdir(new URL("assets/", root));
assert.ok(assets.some(name => name.endsWith(".wasm")));
for (const path of ["index.html", ...assets.map(name => "assets/" + name)]) {
  if (path === "index.html" || /\.(js|css)$/.test(path)) {
    const text = await readFile(new URL(path, root), "utf8");
    assert.doesNotMatch(text, /\/api\/|verify(?:-staging)?\.diff\.|challenges\.cloudflare|service-worker\.js|https?:\/\/[^"']+\.(?:js|css)\b/);
  } else {
    assert.match(path, /^assets\/diff_wasm_bg-[\w-]+\.wasm$/);
  }
}
