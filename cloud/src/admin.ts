import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";

export interface AdminSettings {
  APP_ORIGIN?: string;
  ADMIN_ISSUER?: string;
  ADMIN_AUD?: string;
  ADMIN_EMAIL?: string;
  UI_MODE?: Pick<KVNamespace, "get" | "put">;
}

let cached: { issuer: string; keys: JWTVerifyGetKey } | undefined;

function signingKeys(issuer: string) {
  if (cached?.issuer !== issuer) {
    const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    cached = { issuer, keys };
  }
  return cached.keys;
}

export function isUiMode(value: unknown) {
  return value === "random" || value === "per-load" || value === "classic" || value === "split";
}

async function authorized(request: Request, env: AdminSettings, keys?: JWTVerifyGetKey) {
  const { ADMIN_ISSUER: issuer, ADMIN_AUD: audience, ADMIN_EMAIL: owner } = env;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)
    || !audience || !owner) return false;
  try {
    const { payload } = await jwtVerify(token, keys ?? signingKeys(issuer), {
      issuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "sub", "email"],
    });
    return payload["type"] === "app" && typeof payload["email"] === "string"
      && payload["email"].toLowerCase() === owner.toLowerCase();
  } catch {
    return false;
  }
}

export async function admin(request: Request, env: AdminSettings, html: string, keys?: JWTVerifyGetKey) {
  const url = new URL(request.url);
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
  });
  const error = (status: number) => new Response(null, { status, headers });
  if (url.origin !== env.APP_ORIGIN || url.pathname !== "/admin" || url.search
    || !env.UI_MODE || !await authorized(request, env, keys)) return error(403);
  if (request.method === "GET") {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    headers.set("Content-Type", "text/html; charset=utf-8");
    headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; "
      + "form-action 'none'; connect-src 'self'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'");
    return new Response(html.replaceAll("NONCE", nonce), { headers });
  }
  if (request.method !== "POST" || request.headers.get("Origin") !== url.origin
    || request.headers.get("Sec-Fetch-Site") === "cross-site") return error(403);
  const mode = request.headers.get("X-UI-Mode");
  if (!isUiMode(mode)) return error(400);
  try {
    await env.UI_MODE.put("mode", mode);
    return new Response(null, { status: 204, headers });
  } catch {
    return error(503);
  }
}
