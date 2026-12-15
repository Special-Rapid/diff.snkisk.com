import { admin } from "./admin.ts";
import adminHtml from "./admin.html";
import { createWorker as createLineWorker, Compute } from "./index.ts";
export { Compute };
import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";
import { admissionConfigured, networkKey, verifyVisitor } from "./admission.ts";
import type { AdmissionSettings } from "./admission.ts";
import { jobIdFormat } from "./job-record.ts";
import { JobStore } from "./job-store.ts";
import { DiffContainer } from "./container.ts";
import { IO_TIMEOUT, manifest, slots } from "./state.ts";
import type { Slot } from "./state.ts";
import { publishInput, writeObject } from "./io.ts";

export { JobStore, DiffContainer };

interface Environment extends AdmissionSettings {
  ADMIN_ISSUER?: string;
  ADMIN_AUD?: string;
  ADMIN_EMAIL?: string;
  UI_MODE?: KVNamespace;
  CLOUD_ENABLED: string;
  JOB_INPUTS: R2Bucket;
  JOBS: DurableObjectNamespace<JobStore>;
  COMPUTE: DurableObjectNamespace<Compute>;
  CONTAINERS: DurableObjectNamespace<DiffContainer>;
  JOBS_ENABLED: string;
  UPLOAD_RATE: RateLimit;
  RUN_COMPARISON: Workflow<Payload>;
  JOB_RATE: RateLimit;
}
interface Payload { jobId: string }

const responseHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: responseHeaders });
}

async function hashValue(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function store(env: Environment) {
  return env.JOBS.getByName("admission-v1");
}

export class ComparisonWorkflow extends WorkflowEntrypoint<Environment, Payload> {
  override async run(event: WorkflowEvent<Payload>, step: WorkflowStep) {
    const { jobId } = event.payload;
    await step.do("compare and verify", {
      retries: { limit: 1, delay: "65 seconds", backoff: "constant" },
      timeout: "65 seconds",
    }, async ({ attempt: retry }) => {
      const jobs = store(this.env);
      const attempt = crypto.randomUUID();
      const input = await jobs.obtain(jobId, attempt);
      if (!input) return { recorded: false };
      const container = this.env.CONTAINERS.getByName("slot-" + input.slot);
      try {
        const bytes = await container.execute(jobId, attempt, input.mode, input.uploads);
        const recorded = await jobs.completed(jobId, attempt, bytes);
        if (!recorded) await this.env.JOB_INPUTS.delete(jobId + "/results/" + attempt);
        return { recorded };
      } catch (error) {
        if (retry >= 2) await jobs.rejected(jobId, attempt);
        throw error;
      }
    });
  }
}

function cloudEnabled(env: Environment): boolean {
  return env.JOBS_ENABLED === "true" && env.CLOUD_ENABLED === "true" && admissionConfigured(env);
}

async function api(request: Request, url: URL, env: Environment, verify: typeof verifyVisitor): Promise<Response> {
  const enabled = cloudEnabled(env) && url.origin === env.APP_ORIGIN;
  if (url.pathname === "/api/cloud/status" && request.method === "GET") {
    return json(200, { enabled, verificationOrigin: enabled ? env.TURNSTILE_ORIGIN : undefined });
  }
  if (!enabled) return json(404, { error: "cloud_disabled" });
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || (request.method !== "GET" && !origin)
    || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return json(403, { error: "same_origin_required" });
  }

  const client = request.headers.get("CF-Connecting-IP");
  if (!client || url.search) return json(403, { error: "invalid_request" });
  const delta = request.method === "GET" && !url.pathname.endsWith("/result") ? 1 : 8;
  const rateKey = request.method === "POST" && url.pathname.endsWith("/cancel") ? "cancel:" : "job:";
  const { success } = await env.UPLOAD_RATE.limit({ key: rateKey + client, delta });
  if (!success) return json(429, { error: "rate_limited" });

  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return json(401, { error: "capability_required" });
  const hash = await hashValue(token);
  const jobs = store(env);
  if (url.pathname === "/api/jobs" && request.method === "POST") {
    const length = Number(request.headers.get("Content-Length"));
    if (!Number.isSafeInteger(length) || length <= 0 || length > 4096) {
      return json(400, { error: "invalid_manifest" });
    }
    let body: { id?: string; consent?: boolean; mode?: unknown; sizes?: unknown; proof?: unknown };
    try { body = await request.json(); } catch { return json(400, { error: "invalid_manifest" }); }
    if (!body || body.consent !== true) return json(400, { error: "consent_required" });
    const input = manifest(body.mode, body.sizes);
    if (!input || typeof body.id !== "string" || !jobIdFormat.test(body.id)) {
      return json(400, { error: "invalid_manifest" });
    }
    const existing = await jobs.findAdmission(body.id, hash, input.mode, input.sizes);
    if (existing) return json(201, existing);
    if (typeof body.proof !== "string" || !body.proof || body.proof.length > 2048
      || !(await verify(body.proof, body.id, new URL(env.TURNSTILE_ORIGIN ?? "").hostname, env.TURNSTILE_SECRET ?? ""))) {
      return json(403, { error: "verification_required" });
    }
    const [principal, proofHash] = await Promise.all([networkKey(client, env.ADMISSION_SALT ?? ""), hashValue(body.proof)]);
    // Both routes consume the same rolling budget. A failed second step
    // stays charged and cannot create an unmetered upload capability.
    const budget = env.COMPUTE.getByName("budget-v1");
    if (!await budget.reserve(principal, proofHash, "job:" + body.id)) {
      return json(429, { error: "busy" });
    }
    const accepted = await jobs.admit(body.id, hash, principal, proofHash, input.mode, input.sizes);
    if (accepted.status === "proof_used") return json(403, { error: "verification_required" });
    if (accepted.status === "accepted") return json(201, accepted.job);
    return json(accepted.status === "busy" ? 429 : 404, { error: accepted.status });
  }

  const match = /^\/api\/jobs\/([^/]+)(?:\/(inputs\/([^/]+)|compare|result|status|cancel))?$/.exec(url.pathname);
  if (!match || !match[1] || !jobIdFormat.test(match[1])) return json(404, { error: "not_found" });
  const id = match[1];
  const action = match[2];
  if (action?.startsWith("inputs/") && request.method === "PUT") {
    const slot = slots.find((value) => value === match[3]) as Slot | undefined;
    const length = request.headers.get("Content-Length");
    const bytes = length === null ? NaN : Number(length);
    if (!slot || !Number.isSafeInteger(bytes) || bytes < 0) return json(400, { error: "invalid_upload" });
    const lease = await jobs.reserve(id, hash, slot, bytes, crypto.randomUUID());
    if (!lease) return json(409, { error: "upload_not_admitted" });
    const remove = () => env.JOB_INPUTS.delete(lease.key);
    try {
      const stored = await writeObject(env.JOB_INPUTS, lease.key, request.body, bytes, AbortSignal.timeout(IO_TIMEOUT - 5000));
      if (stored?.size !== bytes) throw new Error("Incomplete input");
    } catch {
      await remove().catch(() => {});
      return json(400, { error: "upload_incomplete" });
    }
    const committed = await publishInput(remove, () => jobs.submitted(id, slot, lease.key));
    return committed ? new Response(null, { status: 204, headers: responseHeaders })
      : json(409, { error: "upload_not_committed" });
  }

  if (action === "compare" && request.method === "POST") {
    if (!(await jobs.enqueue(id, hash))) return json(409, { error: "not_ready" });
    try {
      await env.RUN_COMPARISON.create({ id, params: { jobId: id } });
    } catch {
      // A retry after the Workflow was created returns the existing instance.
      try { await (await env.RUN_COMPARISON.get(id)).status(); } catch {
        return json(503, { error: "queue_unavailable" });
      }
    }
    return json(202, { admitted: true });
  }

  if (action === "cancel" && request.method === "POST") {
    if (!(await jobs.stop(id, hash))) return json(404, { error: "not_found" });
    return json(200, { cancelled: true });
  }

  if (action === "result" && request.method === "GET") {
    const result = await jobs.result(id, hash);
    if (!result) return json(404, { error: "result_unavailable" });
    const object = await env.JOB_INPUTS.get(result.key);
    if (!object || object.size !== result.bytes || !(await jobs.result(id, hash))) {
      return json(404, { error: "result_unavailable" });
    }
    return new Response(object.body, {
      headers: { ...responseHeaders, "Content-Type": "application/octet-stream", "Content-Length": String(object.size) },
    });
  }

  if (action === "status" && request.method === "GET") {
    const job = await jobs.getView(id, hash);
    return job ? json(200, job) : json(404, { error: "not_found" });
  }

  return json(404, { error: "not_found" });
}

export function createWorker(verify = verifyVisitor): ExportedHandler<Environment> {
  const lineWorker = createLineWorker(verify);
  return {
    async fetch(request, env, ctx) {
      try {
        const url = new URL(request.url);
        if (url.pathname === "/admin") return admin(request, env, adminHtml);
        if (url.pathname === "/api/ui-mode") {
          if (request.method !== "GET" || url.origin !== env.APP_ORIGIN) return json(404, {});
          const mode = await env.UI_MODE?.get("mode");
          if (mode !== "classic" && mode !== "split" && mode !== "random") return json(503, {});
          return new Response(mode, { headers: responseHeaders });
        }
        if (url.pathname === "/api/cloud/status" || url.pathname === "/api/jobs" ||
            url.pathname.startsWith("/api/jobs/")) {
          return await api(request, url, env, verify);
        }
        if (!lineWorker.fetch) return json(503, { error: "cloud_unavailable" });
        return await lineWorker.fetch(request, env, ctx);
      } catch {
        return json(503, { error: "cloud_unavailable" });
      }
    },
  };
}

export default createWorker();
