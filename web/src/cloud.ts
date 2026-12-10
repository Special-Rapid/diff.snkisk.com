import type { Comparison, Inputs, Mode, Revision } from "./engine";

const slots: Record<Mode, Revision[]> = { 2: ["left", "right"], 3: ["base", "left", "right"] };
const apiRoot = "/api/jobs";

async function fetchCloud(path: string, options: RequestInit = {}): Promise<Response> {
  const response = await fetch(path, {
    ...options, redirect: "error", cache: "no-store", credentials: "same-origin",
  });
  if (response.status === 429) {
    throw new Error("クラウド処理の利用上限に達しました。時間をおくか、端末内で比較してください。");
  }
  if (!response.ok) throw new Error("クラウド処理を続けられませんでした（" + response.status + "）。");
  return response;
}

export async function cloudVerificationOrigin(): Promise<string | null> {
  try {
    const response = await fetchCloud("/api/cloud/status", { signal: AbortSignal.timeout(4000) });
    const config = await response.json();
    if (!config.enabled || typeof config.verificationOrigin !== "string") return null;
    const url = new URL(config.verificationOrigin);
    return url.origin !== location.origin ? url.origin : null;
  } catch {
    return null;
  }
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", aborted); resolve(); }, ms);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

function decodeResult(bytes: ArrayBuffer, mode: Mode, inputs: Inputs) {
  const revisions = slots[mode];
  const width = mode === 2 ? 4 : 7;
  if (bytes.byteLength % (width * 4) !== 0) throw new Error("比較結果の形式が正しくありません。");
  const data = new DataView(bytes);
  const ranges = new Uint32Array(bytes.byteLength / 4);
  const ends = revisions.map(() => 0);
  for (let row = 0; row < ranges.length; row += width) {
    for (const [index, revision] of revisions.entries()) {
      const offset = row + index * 2;
      const start = data.getUint32(offset * 4, true);
      const end = data.getUint32((offset + 1) * 4, true);
      if ((mode === 3 ? start !== ends[index] : start < ends[index]) || end < start || end > inputs[revision].size) {
        throw new Error("比較結果の範囲が元の入力と一致しません。");
      }
      ranges[offset] = start;
      ranges[offset + 1] = end;
      ends[index] = end;
    }
    if (mode === 3) {
      const kind = data.getUint32((row + 6) * 4, true);
      if (kind > 4) throw new Error("比較結果の種別が正しくありません。");
      ranges[row + 6] = kind;
    }
  }
  if (mode === 3 && revisions.some((revision, index) => ends[index] !== inputs[revision].size)) {
    throw new Error("比較結果が入力の末尾まで含まれていません。");
  }
  return ranges;
}

/** Call only from the explicit consent action for the current set of inputs. */
export async function compareInCloud(mode: Mode, inputs: Inputs, cancellation: AbortSignal, proof: string): Promise<Comparison> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(150_000)]);
  signal.throwIfAborted();

  const id = crypto.randomUUID();
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const authorization = { Authorization: "Bearer " + token };
  const jobUrl = apiRoot + "/" + id;
  const sizes = Object.fromEntries(slots[mode].map((slot) => [slot, inputs[slot].size]));
  try {
    await fetchCloud(apiRoot, {
      method: "POST", body: JSON.stringify({ id, mode, sizes, consent: true, proof }),
      headers: { ...authorization, "Content-Type": "application/json" }, signal,
    });
    for (const revision of slots[mode]) {
      await fetchCloud(jobUrl + "/inputs/" + revision, {
        method: "PUT", headers: authorization,
        body: inputs[revision].slice(0, inputs[revision].size, "application/octet-stream"),
        signal,
      });
    }
    await fetchCloud(jobUrl + "/compare", { method: "POST", headers: authorization, signal });
    for (;;) {
      const response = await fetchCloud(jobUrl + "/status", { headers: authorization, signal });
      const job = await response.json();
      if (job.phase === "ready") break;
      if (job.phase !== "queued" && job.phase !== "running") {
        throw new Error("クラウド処理は完了しませんでした。");
      }
      await pause(1500, signal);
    }
    const result = await fetchCloud(jobUrl + "/result", { headers: authorization, signal });
    const ranges = decodeResult(await result.arrayBuffer(), mode, inputs);
    return { mode, ranges, inputs };
  } catch (error) {
    void fetchCloud(jobUrl + "/cancel", {
      method: "POST", headers: authorization, signal: AbortSignal.timeout(4000),
    }).catch(() => {});
    throw error;
  }
}
