import type { Inputs, Mode, Revision } from "./engine";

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

function jobPhase(value: unknown, id: string, mode: Mode) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !("id" in value) || value.id !== id || !("mode" in value) || value.mode !== mode ||
      !("phase" in value) || typeof value.phase !== "string") return null;
  return value.phase;
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", aborted); resolve(); }, ms);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

async function readResult(response: Response) {
  const length = response.headers.get("Content-Length");
  const size = Number(length);
  if (length === null || !Number.isSafeInteger(size) || size < 0 || size > 64 * 1024 * 1024 ||
      size % 4 || response.headers.get("Content-Type") !== "application/octet-stream") {
    await response.body?.cancel();
    throw new Error("比較結果のサイズが正しくありません。");
  }
  const bytes = new Uint8Array(size);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("比較結果がありません。");
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (offset !== size) throw new Error("比較結果が途中で切れました。");
  const words = new Uint32Array(bytes.buffer);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < words.length; i++) words[i] = view.getUint32(4 * i, true);
  return words;
}

/** Call only from the explicit consent action for the current set of inputs. */
export async function compareInCloud(mode: Mode, inputs: Inputs, cancellation: AbortSignal, proof: string, sending: () => void): Promise<Uint32Array> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(150_000)]);
  signal.throwIfAborted();

  const id = crypto.randomUUID();
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const authorization = { Authorization: "Bearer " + token };
  const jobUrl = apiRoot + "/" + id;
  const sizes = Object.fromEntries(slots[mode].map((slot) => [slot, inputs[slot].size]));
  try {
    const reservation = await fetchCloud(apiRoot, {
      method: "POST", body: JSON.stringify({ id, mode, sizes, consent: true, proof }),
      headers: { ...authorization, "Content-Type": "application/json" }, signal,
    });
    if (reservation.status !== 201) throw new Error("受付を確認できませんでした。");
    const receipt: unknown = await reservation.json();
    if (jobPhase(receipt, id, mode) !== "uploading") {
      throw new Error("受付内容が一致しません。");
    }
    signal.throwIfAborted();
    sending();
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
      const phase = jobPhase(await response.json(), id, mode);
      if (phase === "ready") break;
      if (phase !== "queued" && phase !== "running") {
        throw new Error("クラウド処理は完了しませんでした。");
      }
      await pause(1500, signal);
    }
    const result = await fetchCloud(jobUrl + "/result", { headers: authorization, signal });
    return await readResult(result);
  } finally {
    void fetchCloud(jobUrl + "/cancel", {
      method: "POST", headers: authorization, signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
}
