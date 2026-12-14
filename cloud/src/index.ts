import { DurableObject } from "cloudflare:workers";
import compiled from "../../target/web-wasm/diff_wasm_bg.wasm";
import { initSync, verified_line_ranges } from "../../target/web-wasm/diff_wasm.js";
import { admissionConfigured, networkKey, verifyVisitor, type AdmissionSettings } from "./admission.ts";
import { maxSize, pair, readPairBody } from "./protocol.ts";

interface Env extends AdmissionSettings {
  COMPUTE: DurableObjectNamespace<Compute>;
  JOB_RATE: RateLimit;
  CLOUD_ENABLED: string;
}

const day = 86_400_000;
const lifetime = 90_000;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const reject = (status: number) => new Response(null, { status, headers });

async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export class Compute extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY, network TEXT NOT NULL, proof TEXT UNIQUE NOT NULL,
      created INTEGER NOT NULL, spent INTEGER NOT NULL DEFAULT 0)`);
  }

  async reserve(network: string, proof: string, id: string) {
    const store = this.ctx.storage;
    // Schedule cleanup before admitting a job, even if no other request arrives.
    if (await store.getAlarm() === null) await store.setAlarm(Date.now() + day);
    return store.transactionSync(() => {
      const now = Date.now();
      const sql = store.sql;
      sql.exec("DELETE FROM tickets WHERE created <= ?", now - day);
      const rows = sql.exec("SELECT id, network, proof, created FROM tickets").toArray();
      const active = rows.filter(r => Number(r['created']) > now - lifetime);
      if (rows.length >= 40 || active.length >= 4 ||
          rows.some(r => r['id'] === id || r['proof'] === proof) ||
          rows.filter(r => r['network'] === network).length >= 4 ||
          active.some(r => r['network'] === network)) return false;
      sql.exec("INSERT INTO tickets(id,network,proof,created) VALUES (?,?,?,?)", id, network, proof, now);
      return true;
    });
  }

  override async alarm() {
    const store = this.ctx.storage;
    store.sql.exec("DELETE FROM tickets WHERE created <= ?", Date.now() - day);
    const first = store.sql.exec("SELECT MIN(created) AS oldest FROM tickets").one()['oldest'];
    if (first !== null) await store.setAlarm(Number(first) + day);
  }

  override async fetch(request: Request) {
    const id = request.headers.get("X-Ticket");
    const network = request.headers.get("X-Network");
    if (!id || !network) return reject(403);
    const spent = this.ctx.storage.transactionSync(() =>
      this.ctx.storage.sql.exec(
        "UPDATE tickets SET spent=1 WHERE id=? AND network=? AND spent=0 AND created>? RETURNING created",
        id, network, Date.now() - lifetime,
      ).toArray());
    if (spent.length !== 1 || !spent[0]) return reject(403);
    const deadline = Number(spent[0]['created']) + lifetime;
    const bytes = await readPairBody(request.body, Number(request.headers.get("X-Size")), deadline);
    if (!bytes) return reject(410);
    const inputs = pair(bytes);
    if (!inputs) return reject(400);
    initSync({ module: compiled });
    const result = verified_line_ranges(inputs[0], inputs[1], 65_536);
    return new Response(result, { headers: { ...headers, "Content-Type": "application/octet-stream" } });
  }
}

function verificationFrame(env: Env) {
  return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8">
    <title>クラウド利用の確認</title>
    <body style="margin:0"><div id="check" data-sitekey="${env.TURNSTILE_SITEKEY}" data-parent="${env.APP_ORIGIN}"></div>
    <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" defer></script>
    <script src="/cloud-check.js" defer></script>`, {
    headers: {
      ...headers, "Content-Type": "text/html;charset=UTF-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; frame-ancestors " + env.APP_ORIGIN + "; form-action 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function createWorker(verify = verifyVisitor): ExportedHandler<Env> {
  return {
    async fetch(request, env) {
      try {
        const url = new URL(request.url);
        if (env.CLOUD_ENABLED !== "true" || !admissionConfigured(env)) return reject(404);
        if (url.origin === env.TURNSTILE_ORIGIN && url.pathname === "/api/cloud/check" &&
            request.method === "GET") return verificationFrame(env);
        if (url.origin !== env.APP_ORIGIN || url.search) return reject(404);
        if (request.method !== "POST" || request.headers.get("Origin") !== env.APP_ORIGIN ||
            request.headers.get("X-Diff-Consent") !== "line-ids-v1") return reject(403);
        const ip = request.headers.get("CF-Connecting-IP");
        if (!ip) return reject(403);
        const key = await networkKey(ip, env.ADMISSION_SALT!);
        if (!(await env.JOB_RATE.limit({ key })).success) return reject(429);
        const stub = env.COMPUTE.getByName("budget-v1");
        if (url.pathname === "/api/v1/reserve") {
          const token = request.headers.get("X-Proof");
          if ((request.body && request.headers.get("Content-Length") !== "0") || !token || token.length > 2048 ||
              !await verify(token, crypto.randomUUID(), new URL(env.TURNSTILE_ORIGIN!).hostname,
                env.TURNSTILE_SECRET!)) return reject(403);
          const ticket = crypto.randomUUID();
          if (!await stub.reserve(key, await hash(token), await hash(ticket))) return reject(429);
          return Response.json({ ticket }, { headers });
        }
        if (url.pathname !== "/api/v1/compare") return reject(404);
        const ticket = request.headers.get("X-Ticket");
        if (!ticket || ticket.length !== 36) return reject(403);
        const size = Number(request.headers.get("Content-Length"));
        if (!Number.isSafeInteger(size) || size < 18 || size > maxSize ||
            request.headers.has("Content-Encoding") ||
            request.headers.get("Content-Type") !== "application/octet-stream") return reject(413);
        return await stub.fetch("https://compute.invalid/", {
          method: "POST", body: request.body,
          headers: { "X-Size": String(size), "X-Network": key, "X-Ticket": await hash(ticket) },
        });
      } catch {
        return reject(503);
      }
    },
  };
}

export default createWorker();
