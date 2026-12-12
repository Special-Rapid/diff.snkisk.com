export async function requestRanges(body: Uint8Array<ArrayBuffer>, proof: string, signal: AbortSignal, sending: () => void) {
  const headers = { "X-Diff-Consent": "line-ids-v1" };
  const options: RequestInit = {
    method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  };
  const reservation = await fetch("/api/v1/reserve", {
    ...options, headers: { ...headers, "X-Proof": proof },
  });
  if (!reservation.ok) throw new Error("Reservation unavailable");
  const data: unknown = await reservation.json();
  if (typeof data !== "object" || data === null || Array.isArray(data) || !("ticket" in data)) {
    throw new Error("Invalid ticket");
  }
  const { ticket } = data;
  if (typeof ticket !== "string" || !/^[a-f0-9-]{36}$/.test(ticket)) throw new Error("Invalid ticket");
  signal.throwIfAborted();
  sending();
  const result = await fetch("/api/v1/compare", {
    ...options, body, headers: { ...headers, "X-Ticket": ticket, "Content-Type": "application/octet-stream" },
  });
  if (!result.ok || result.headers.get("Content-Type") !== "application/octet-stream") {
    throw new Error("Comparison unavailable");
  }
  const reader = result.body?.getReader();
  if (!reader) throw new Error("Missing result");
  const bytes = new Uint8Array(1_048_576);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) throw new Error("Invalid size");
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (size % 16) throw new Error("Invalid size");
  return new Uint32Array(bytes.buffer.slice(0, size));
}

export function verificationFor(origin: string): string | null {
  switch (origin) {
    case "https://diff.snkisk.com": return "https://verify.diff.snkisk.com";
    case "https://staging.diff.snkisk.com": return "https://verify-staging.diff.snkisk.com";
    case "http://127.0.0.1:19838": return "http://localhost:19838";
    default: return null;
  }
}
