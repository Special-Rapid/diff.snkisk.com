import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = new URL("../paid.jsonc", import.meta.url);
const config = JSON.parse(await readFile(source, "utf8"));
const localPath = (path) => fileURLToPath(new URL(path, source));
delete config.$schema;
config.main = localPath("./scripts/local-worker.ts");
config.assets.directory = localPath(config.assets.directory);
for (const container of config.containers) {
  for (const image of Object.values(container.images)) image.dockerfile = localPath(image.dockerfile);
}
const port = process.argv[3] ?? "19823";
Object.assign(config.vars, {
  CLOUD_ENABLED: "true", JOBS_ENABLED: "true",
  APP_ORIGIN: "http://127.0.0.1:" + port,
  TURNSTILE_ORIGIN: "http://localhost:" + port,
  TURNSTILE_SITEKEY: "1x00000000000000000000AA",
  TURNSTILE_SECRET: "local-fixture-only",
  ADMISSION_SALT: "this-value-is-only-for-synthetic-smoke-tests",
});
await writeFile(process.argv[2], JSON.stringify(config));
