export interface CacheState {
  disabled?: boolean;
  available: boolean;
  retained: boolean;
  version: string;
}

// The caller first checks the WindowProxy and the expected origin. Ignore unrelated
// channels. A failure on the selected channel ends the wait with local comparison.
export function readProof(data: unknown, channel: string): string | null {
  if (!channel || typeof data !== "object" || data === null || Array.isArray(data) ||
      !("channel" in data) || data.channel !== channel) return null;
  return "type" in data && data.type === "cloud-check-ok" &&
    "proof" in data && typeof data.proof === "string" && data.proof.length <= 2048 ? data.proof : "";
}

export function readCacheState(data: unknown): CacheState | null {
  if (typeof data !== "object" || data === null || Array.isArray(data) ||
      ("error" in data && data.error !== false) ||
      !("available" in data) || typeof data.available !== "boolean" ||
      !("retained" in data) || typeof data.retained !== "boolean" ||
      !("version" in data) || typeof data.version !== "string") return null;
  const state: CacheState = { available: data.available, retained: data.retained, version: data.version };
  if ("disabled" in data) {
    if (typeof data.disabled !== "boolean") return null;
    state.disabled = data.disabled;
  }
  return state;
}

export function cacheChanged(data: unknown): boolean {
  return typeof data === "object" && data !== null && !Array.isArray(data) &&
    "type" in data && data.type === "diff-cache-changed";
}
