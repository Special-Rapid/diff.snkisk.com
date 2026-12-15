type Variant = "classic" | "split";
const bucketKey = "diff-ui-cohort-v1";
const lastKey = "diff-ui-last-v1";

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function save(key: string, value: Variant) {
  try { localStorage.setItem(key, value); } catch { /* Private storage may be unavailable. */ }
}

function draw(): Variant {
  return Math.random() < 0.5 ? "classic" : "split";
}

export function choose(mode: unknown): Variant {
  if (mode === "split" || mode === "classic") return mode;
  if (mode === "per-load") return draw();
  if (mode !== "random") return read(lastKey) === "split" ? "split" : "classic";
  const prior = read(bucketKey);
  if (prior === "split" || prior === "classic") return prior;
  const bucket = draw();
  save(bucketKey, bucket);
  return bucket;
}

// Decide once before mounting. A delayed response must never replace an editor.
export async function splitEnabled() {
  let mode: unknown;
  try {
    const response = await fetch("/api/ui-mode", {
      credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1800),
    });
    if (response.ok) mode = await response.text();
  } catch { /* Offline clients reuse the last applied view. */ }
  const variant = choose(mode);
  save(lastKey, variant);
  return variant === "split";
}
