import { DurableObject } from "cloudflare:workers";
import { INPUT_LIMIT, RESULT_LIMIT, slots } from "./state.ts";
import type { Mode, Slot, Upload } from "./state.ts";
import { writeObject } from "./io.ts";

const computeDeadline = 48_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DiffContainer extends DurableObject<{ JOB_INPUTS: R2Bucket }> {
  private busy = false;

  async execute(
    id: string, attempt: string, mode: Mode, uploads: Partial<Record<Slot, Upload>>,
  ): Promise<number> {
    if (this.busy) throw new Error("Compute slot occupied");
    this.busy = true;
    try {
      return await this.runFresh(id, attempt, mode, uploads);
    } finally {
      this.busy = false;
    }
  }

  private async runFresh(
    id: string, attempt: string, mode: Mode, uploads: Partial<Record<Slot, Upload>>,
  ): Promise<number> {
    const container = this.ctx.container;
    if (!container) throw new Error("No compute container");
    const image = container.images["base"];
    if (!image) throw new Error("Missing compute image");
    if (container.running) await container.destroy();
    container.start({ image, instance: "basic", enableInternet: false });
    const port = container.getTcpPort(8080);
    const signal = AbortSignal.timeout(computeDeadline);
    const resultKey = id + "/results/" + attempt;
    let stage = "startup";
    try {
      await container.setInactivityTimeout(computeDeadline);
      for (let tries = 0; ; tries += 1) {
        try {
          const health = await port.fetch("http://container/health", { signal });
          if (health.ok) { await health.arrayBuffer(); break; }
        } catch {
          signal.throwIfAborted();
        }
        if (tries >= 40) throw new Error("Compute container did not become ready");
        await sleep(200);
      }
      stage = "input";
      for (const slot of slots) {
        const upload = uploads[slot];
        if (!upload) continue;
        if (!upload.stored) throw new Error("Missing committed input");
        const object = await this.env.JOB_INPUTS.get(upload.stored);
        if (!object || object.size !== upload.bytes || object.size > INPUT_LIMIT) {
          throw new Error("Missing or invalid input object");
        }
        const stream = new FixedLengthStream(object.size);
        const [response] = await Promise.all([
          port.fetch("http://container/slots/" + slot, { method: "PUT", body: stream.readable, signal }),
          object.body.pipeTo(stream.writable, { signal }),
        ]);
        if (response.status !== 204) throw new Error("Compute container rejected input");
      }
      stage = "compute";
      const response = await port.fetch("http://container/compare/" + mode, { method: "POST", signal });
      const length = response.headers.get("Content-Length");
      const size = length === null ? NaN : Number(length);
      const header = mode === 2 ? 0 : 4;
      if (!response.ok || !Number.isSafeInteger(size) || size < header || size > RESULT_LIMIT || (size - header) % 16 !== 0) {
        throw new Error("Compute container did not return a complete result");
      }
      stage = "result";
      const stored = await writeObject(this.env.JOB_INPUTS, resultKey, response.body, size, signal);
      if (!stored || stored.size !== size) throw new Error("Result write did not complete");
      return size;
    } catch {
      throw new Error("Compute failed at " + stage);
    } finally {
      await container.destroy();
    }
  }
}
