import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const index = new URL("index.html", dist);
const rawHtml = await readFile(index, "utf8");
const template = await readFile(new URL("../offline/service-worker.js", import.meta.url), "utf8");
const buildMarker = '<meta name="diff-build" content="">';
if (rawHtml.split(buildMarker).length !== 2) throw new Error("Missing or duplicate build marker");

const files = (await readdir(new URL("assets/", dist), { withFileTypes: true }))
  .map((file) => {
    if (!file.isFile() || !/^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]+\.(?:css|js|wasm)$/.test(file.name)) {
      throw new Error("Unexpected asset in the production build: " + file.name);
    }
    return "/assets/" + file.name;
  })
  // Cloud uploads require a live connection and fresh consent.
  .filter(path => !path.startsWith("/assets/cloud-"))
  .sort();
if (![".css", ".js", ".wasm"].every((extension) => files.some((file) => file.endsWith(extension)))
    || !files.some((file) => file.includes("/engine.worker-"))) {
  throw new Error("Offline bootstrap assets were not found");
}
const assets = Object.fromEntries(await Promise.all(files.map(async (file) =>
  [file, digest(await readFile(new URL(file.slice(1), dist)))],
)));
const version = digest(JSON.stringify([rawHtml, assets, template])).slice(0, 24);
const html = rawHtml.replace(buildMarker, '<meta name="diff-build" content="' + version + '">');
assets["/"] = digest(html);

if (template.split("/* BUILD_MANIFEST */").length !== 2) throw new Error("Missing worker build marker");
await Promise.all([
  writeFile(index, html),
  writeFile(new URL("service-worker.js", dist), template.replace(
    "/* BUILD_MANIFEST */", "const BUILD = " + JSON.stringify({ version, assets }) + ";",
  )),
]);
