// Full-text jobs have independent per-input limits. Never upgrade an ID-only
// proposal to a full-text upload, even if its dictionary would be too large.
export function eligibleForJob(input: Uint8Array) {
  if (input.byteLength > 40_000_000) return false;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let points = 0;
  try {
    for (let i = 0; i < input.length; i += 65536) {
      const chunk = input.subarray(i, i + 65536);
      decoder.decode(chunk, { stream: true });
      for (const byte of chunk) if ((byte & 192) !== 128 && ++points > 10_000_000) return false;
    }
    decoder.decode();
    return true;
  } catch {
    return false;
  }
}

// Three-way frames start with the byte length of base→left edits.
// The remaining records describe base→right. WASM verifies both against source bytes.
export function unpackEdits(data: Uint32Array, three: boolean) {
  if (!three && data.length % 4 === 0) return [data, new Uint32Array()] as const;
  const size = data[0];
  if (three && size !== undefined && data.length % 4 === 1 && size % 16 === 0 && size <= data.byteLength - 4) {
    const split = 1 + size / 4;
    return [data.subarray(1, split), data.subarray(split)] as const;
  }
  throw new Error("比較結果の形式が正しくありません。");
}
