const width = 7;
const maxSide = 65_536 * width;
export const maxSize = 4 + 2 * maxSide;

export function pair(body: Uint8Array): [Uint8Array, Uint8Array] | null {
  if (body.length < 4 || body.length > maxSize) return null;
  const split = new DataView(body.buffer, body.byteOffset).getUint32(0);
  const other = body.length - 4 - split;
  for (const size of [split, other]) {
    if (size <= 0 || size > maxSide || size % width !== 0) return null;
  }
  // The first occurrence of each new ID must be the next integer.
  let next = 0;
  for (let i = 4; i < body.length; i += width) {
    if (body[i + 6] !== 10) return null;
    let id = 0;
    for (let j = 0; j < 6; j++) {
      const digit = body[i + j];
      if (digit === undefined) return null;
      if (digit >= 48 && digit <= 57) id = id * 16 + digit - 48;
      else if (digit >= 97 && digit <= 102) id = id * 16 + digit - 87;
      else return null;
    }
    if (id > next) return null;
    if (id === next) next++;
  }
  return [body.subarray(4, 4 + split), body.subarray(4 + split)];
}

// Bound both actual bytes and wall time, even for a stalled or truncated stream.
export async function readPairBody(
  stream: ReadableStream<Uint8Array> | null, size: number, deadline: number,
): Promise<Uint8Array | null> {
  if (!stream || !Number.isSafeInteger(size) || size < 18 || size > maxSize) return null;
  const reader = stream.getReader();
  const bytes = new Uint8Array(size);
  const timer = setTimeout(() => { void reader.cancel().catch(() => {}); }, Math.max(0, deadline - Date.now()));
  let offset = 0;
  try {
    while (Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) return offset === size && Date.now() < deadline ? bytes : null;
      if (value.length > size - offset) return null;
      bytes.set(value, offset);
      offset += value.length;
    }
    return null;
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
