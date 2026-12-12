export const challengeAction = "diff_admit";
const verificationUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface AdmissionSettings {
  TURNSTILE_SITEKEY?: string;
  TURNSTILE_SECRET?: string;
  ADMISSION_SALT?: string;
  APP_ORIGIN?: string;
  TURNSTILE_ORIGIN?: string;
}

function httpsOrigin(value?: string): string | null {
  if (!value) return null;
  try {
    const { origin, protocol, hostname } = new URL(value);
    const loopback = hostname === "localhost" || hostname === "127.0.0.1";
    return value === origin && (protocol === "https:" || (loopback && protocol === "http:")) ? origin : null;
  } catch {
    return null;
  }
}

export function originsConfigured(env: AdmissionSettings): boolean {
  const app = httpsOrigin(env.APP_ORIGIN);
  const verification = httpsOrigin(env.TURNSTILE_ORIGIN);
  return app !== null && verification !== null
    && new URL(app).hostname !== new URL(verification).hostname;
}

export function admissionConfigured(env: AdmissionSettings): boolean {
  return originsConfigured(env) && /^[A-Za-z0-9_-]{8,128}$/.test(env.TURNSTILE_SITEKEY ?? "")
    && Boolean(env.TURNSTILE_SECRET) && (env.ADMISSION_SALT?.length ?? 0) >= 32;
}

function addressGroup(client: string): string {
  if (!client.includes(":")) return client;
  const [front, back] = client.toLowerCase().split("::");
  const parts = front ? front.split(":") : [];
  if (back !== undefined) {
    const tail = back ? back.split(":") : [];
    parts.push(...Array<string>(Math.max(0, 8 - parts.length - tail.length)).fill("0"), ...tail);
  }
  return parts.slice(0, 4).map((part) => Number.parseInt(part, 16).toString(16)).join(":") + "/64";
}

export async function networkKey(client: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(salt),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hash = await crypto.subtle.sign("HMAC", key, encoder.encode(addressGroup(client)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyVisitor(
  token: string, jobId: string, hostname: string, secret: string, send: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const result = await send(verificationUrl, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(7000),
      body: new URLSearchParams({ secret, response: token, idempotency_key: jobId }),
    });
    if (!result.ok) return false;
    const proof = await result.json() as { success?: boolean; hostname?: string; action?: string };
    return proof.success === true && proof.hostname === hostname && proof.action === challengeAction;
  } catch {
    return false;
  }
}
