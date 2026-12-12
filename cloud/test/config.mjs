import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const config = JSON.parse(readFileSync("cloud/wrangler.jsonc", "utf8"));
config.assets.directory = resolve("web/dist");
config.main = resolve("cloud/test/local.ts");
config.vars = {
  CLOUD_ENABLED: "true",
  APP_ORIGIN: "http://127.0.0.1:19838",
  TURNSTILE_ORIGIN: "http://localhost:19838",
  TURNSTILE_SITEKEY: "fixture-only",
  TURNSTILE_SECRET: "fixture",
  ADMISSION_SALT: "fixture-only".repeat(4),
};
mkdirSync(".local", { recursive: true });
writeFileSync(".local/free-test.json", JSON.stringify(config));
