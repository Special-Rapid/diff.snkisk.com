import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const address = "127.0.0.1:19872";
const modes = ["random", "per-load", "classic", "split"];
const cli = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));

export function dashboard(store, published) {
  const token = randomBytes(32).toString("hex");
  let busy = false;
  return createServer(async (req, res) => {
    const finish = (code, body = "") => { res.writeHead(code); res.end(body); };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" + token + "'");
    if (req.headers.host !== address) return finish(403);
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      try {
        const html = await readFile(new URL("./ui-admin.html", import.meta.url), "utf8");
        return finish(200, html.replaceAll("NONCE", token));
      } catch { return finish(500); }
    }
    if (req.method !== "POST" || req.headers.origin !== "http://" + address ||
        req.headers["x-admin"] !== token) return finish(403);
    const mode = req.url?.slice(1);
    if (mode !== "status" && !modes.includes(mode)) return finish(400);
    if (busy) return finish(409);
    busy = true;
    try {
      if (mode !== "status") await store(mode);
      const saved = await store();
      const live = await published().catch(() => "");
      res.setHeader("Content-Type", "application/json");
      finish(200, JSON.stringify({
        saved: modes.includes(saved) ? saved : null,
        live: modes.includes(live) ? live : null,
      }));
    } catch { finish(502); }
    finally { busy = false; }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = (await readFile(new URL("../../.local/ab/id", import.meta.url), "utf8")).trim();
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid namespace ID");
  const store = async mode => {
    const args = mode ? ["put", "mode", mode] : ["get", "mode", "--text"];
    const { stdout } = await promisify(execFile)(cli, ["kv", "key", ...args, "--namespace-id", id, "--remote"], {
      timeout: 20000, env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    });
    return stdout.trim();
  };
  const published = async () => (await fetch("https://diff.snkisk.com/api/ui-mode", {
    signal: AbortSignal.timeout(5000), redirect: "error",
  })).text();
  dashboard(store, published).listen(19872, "127.0.0.1", () => console.log("http://" + address));
}
