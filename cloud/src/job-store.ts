import { DurableObject } from "cloudflare:workers";
import {
  acceptResult, acceptUpload, cancel, claim, fail, JOB_LIFETIME, newJob, permitUpload, queue, view,
} from "./state.ts";
import type { Job, Mode, Slot } from "./state.ts";
import { readJob, sameInputs, type JobRow } from "./job-record.ts";

type Sizes = Partial<Record<Slot, number>>;

const concurrency = 4;
const daily = 40;
const dailyPerNetwork = 4;
const proofLifetime = 10 * 60_000;
const day = 24 * 60 * 60_000;
const recheckInterval = 15 * 60_000;

export class JobStore extends DurableObject<CloudEnv> {
  constructor(state: DurableObjectState, env: CloudEnv) {
    super(state, env);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, phase TEXT, created INTEGER, record TEXT)",
    );
  }

  private get(id: string): Job | undefined {
    const [row] = this.ctx.storage.sql.exec<JobRow>("SELECT id, phase, created, record FROM jobs WHERE id = ?", id).toArray();
    return row ? readJob(row, concurrency) : undefined;
  }

  private save(job: Job): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO jobs (id, phase, created, record) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET phase = excluded.phase, record=excluded.record",
      job.id, job.phase, job.created, JSON.stringify(job),
    );
  }

  private authorized(id: string, hash: string): Job | undefined {
    const job = this.get(id);
    return job?.hash === hash ? job : undefined;
  }

  private change<T>(id: string, operation: (job: Job) => T): T | null {
    return this.ctx.storage.transactionSync(() => {
      const job = this.get(id);
      if (!job) return null;
      const result = operation(job);
      if (result) this.save(job);
      return result;
    });
  }

  private async schedule(time: number) {
    await this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.ctx.storage.getAlarm();
      if (!current || current > time) await this.ctx.storage.setAlarm(time);
    });
  }

  findAdmission(id: string, hash: string, mode: Mode, sizes: Sizes) {
    const existing = this.authorized(id, hash);
    if (!existing || !sameInputs(existing, mode, sizes)) return null;
    return view(existing, Date.now());
  }

  async admit(id: string, hash: string, principal: string, proofHash: string, mode: Mode, sizes: Sizes) {
    const now = Date.now();
    await this.schedule(now + JOB_LIFETIME);
    return this.ctx.storage.transactionSync(() => {
      const existing = this.get(id);
      if (existing) {
        if (existing.hash !== hash || !sameInputs(existing, mode, sizes)) {
          return { status: "unavailable" as const };
        }
        return { status: "accepted" as const, job: view(existing, now) };
      }
      const sql = this.ctx.storage.sql;
      const usedProof = sql.exec<{ count: number }>(
        "SELECT count(*) AS count FROM jobs WHERE created >= ? AND json_extract(record, '$.proofHash') = ?",
        now - proofLifetime, proofHash,
      ).one().count;
      if (usedProof) return { status: "proof_used" as const };
      const active = sql.exec<JobRow>("SELECT id, phase, created, record FROM jobs WHERE phase != 'cleaned'").toArray();
      const occupied = new Set(active.map(row => readJob(row, concurrency).containerSlot));
      const slot = Array.from({ length: concurrency }, (_, i) => i).find(i => !occupied.has(i));
      const used = sql.exec<{ count: number }>("SELECT count(*) AS count FROM jobs WHERE created >= ?", now - day).one().count;
      const narrow = sql.exec<{ count: number }>(
        "SELECT count(*) AS count FROM jobs WHERE created >= ? AND json_extract(record, '$.principal') = ?",
        now - day, principal,
      ).one().count;
      const owned = sql.exec<{ count: number }>(
        "SELECT count(*) AS count FROM jobs WHERE phase != 'cleaned' AND json_extract(record, '$.principal') = ?",
        principal,
      ).one().count;
      if (used >= daily || active.length >= concurrency || slot === undefined || narrow >= dailyPerNetwork || owned >= 1) {
        return { status: "busy" as const };
      }
      const job = newJob(id, hash, mode, sizes, now);
      job.containerSlot = slot;
      job.principal = principal;
      job.proofHash = proofHash;
      this.save(job);
      return { status: "accepted" as const, job: view(job, now) };
    });
  }

  getView(id: string, hash: string) {
    const job = this.authorized(id, hash);
    return job ? view(job, Date.now()) : null;
  }

  reserve(id: string, hash: string, slot: Slot, bytes: number, nonce: string) {
    return this.change(id, (job) => {
      if (job.hash !== hash || job.uploads[slot]?.bytes !== bytes) return null;
      return permitUpload(job, slot, nonce, Date.now()) ?? null;
    });
  }

  submitted(id: string, slot: Slot, key: string) {
    return this.change(id, (job) => acceptUpload(job, slot, key, Date.now())) ?? false;
  }

  enqueue(id: string, hash: string) {
    return this.change(id, (job) => job.hash === hash && queue(job, Date.now()));
  }

  obtain(id: string, nonce: string) {
    return this.change(id, (job) =>
      job.containerSlot !== undefined && job.containerSlot >= 0 && job.containerSlot < concurrency &&
      claim(job, nonce, Date.now()) ? { slot: job.containerSlot, mode: job.mode, uploads: job.uploads } : null,
    );
  }

  completed(id: string, nonce: string, bytes: number) {
    return this.change(id, (job) => acceptResult(job, nonce, bytes, Date.now()));
  }

  async rejected(id: string, nonce: string) {
    const retire = this.change(id, (job) => fail(job, nonce, Date.now()) ? job.retireAfter : null);
    if (retire) await this.schedule(retire);
  }

  result(id: string, hash: string) {
    const job = this.authorized(id, hash);
    return job?.phase === "ready" && job.expires > Date.now() ? job.result : undefined;
  }

  async stop(id: string, hash: string) {
    const retire = this.change(id, (job) => {
      if (job.hash !== hash) return null;
      cancel(job, Date.now());
      return job.retireAfter;
    });
    if (!retire) return false;
    await this.schedule(retire);
    return true;
  }

  override async alarm() {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const rows = sql.exec<JobRow>("SELECT id, phase, created, record FROM jobs").toArray();
    let next = now + day;
    for (const row of rows) {
      let job: Job;
      try {
        job = readJob(row, concurrency);
      } catch {
        // Never derive a deletion prefix from a damaged record. Keep the
        // independent bucket lifecycle and continue sweeping valid rows.
        next = Math.min(next, now + recheckInterval);
        continue;
      }
      if (job.expires > now && !["cancelled", "failed"].includes(job.phase)) {
        next = Math.min(next, job.expires);
        continue;
      }
      if (job.retireAfter > now) {
        next = Math.min(next, job.retireAfter);
        continue;
      }
      try {
        const listed = await this.env.JOB_INPUTS.list({ prefix: job.id + "/", limit: 1000 });
        const keys = listed.objects.map((object) => object.key);
        if (keys.length) await this.env.JOB_INPUTS.delete(keys);
        if (listed.truncated || (await this.env.JOB_INPUTS.list({ prefix: job.id + "/", limit: 1 })).objects.length) {
          next = Math.min(next, now + 30_000);
          continue;
        }
        if (job.created + day <= now) {
          sql.exec("DELETE FROM jobs WHERE id = ?", job.id);
          continue;
        }
        // A slow storage write can outlive the original cleanup pass.
        // Retain a minimal record until the last scheduled sweep succeeds.
        const checkAgain = Math.min(job.created + day, now + recheckInterval);
        this.change(job.id, (current) => {
          current.phase = "cleaned";
          current.retireAfter = checkAgain;
          current.hash = "";
          current.uploads = {};
          if (current.created + proofLifetime <= now) delete current.proofHash;
          delete current.attempt;
          delete current.result;
          return true;
        });
        next = Math.min(next, checkAgain);
      } catch {
        next = Math.min(next, now + 30_000);
      }
    }
    await this.schedule(next);
  }
}

interface CloudEnv {
  JOB_INPUTS: R2Bucket;
}
