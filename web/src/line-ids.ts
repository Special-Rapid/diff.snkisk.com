// Protocol 1 encodes each distinct line as six hex digits and LF. The
// dictionary only lives for one comparison. Neither text nor paths leave it.
const width = 7;
const maxLines = 65_536;
const maxBytes = 40_000_000;
const maxPoints = 10_000_000;

interface Scan {
  input: Uint8Array;
  offsets: number[];
}

function scan(input: Uint8Array): Scan | undefined {
  if (!input.length || input.length > maxBytes) return;
  const offsets = [0];
  let points = 0;
  for (let i = 0; i < input.length; i++) {
    const byte = input[i];
    if (byte === undefined) return;
    if ((byte & 0xc0) !== 0x80 && ++points > maxPoints) return;
    if (byte === 10 || i === input.length - 1) {
      offsets.push(i + 1);
      if (offsets.length > maxLines + 1) return;
    }
  }
  return { input, offsets };
}

export interface Assignment {
  // 2-way compares 0 to 1. In 3-way select one side against base (0).
  side: 1 | 2;
  body: Uint8Array;
  restore: (result: Uint32Array) => Uint32Array;
}

export function planAssignment(inputs: Uint8Array[]): Assignment | undefined {
  if (inputs.length !== 2 && inputs.length !== 3) return;
  if (!inputs[0]) return;
  const base = scan(inputs[0]);
  if (!base) return;
  let best: { side: 1 | 2; target: Scan; size: number; saved: number } | undefined;
  for (const side of [1, 2] as const) {
    if (!inputs[side]) continue;
    const target = scan(inputs[side]);
    if (!target) continue;
    const size = 4 + width * (base.offsets.length + target.offsets.length - 2);
    const saved = base.input.length + target.input.length - size;
    if (saved > 0 && (!best || saved > best.saved)) best = { side, target, size, saved };
  }
  if (!best) return;
  const { side, target, size } = best;
  const body = new Uint8Array(size);
  const split = width * (base.offsets.length - 1);
  new DataView(body.buffer).setUint32(0, split);
  const ids = new Map<string, number>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let cursor = 4;
  for (const { input, offsets } of [base, target]) {
    for (let i = 1; i < offsets.length; i++) {
      const text = decoder.decode(input.subarray(offsets[i - 1], offsets[i]));
      let id = ids.get(text);
      if (id === undefined) {
        id = ids.size;
        ids.set(text, id);
      }
      const token = id.toString(16).padStart(6, "0");
      for (let j = 0; j < 6; j++) body[cursor++] = token.charCodeAt(j);
      body[cursor++] = 10;
    }
  }
  return { side, body, restore: restoreOffsets(base.offsets, target.offsets) };
}

// The consumer must verify reconstructed gaps against the original bytes.
function coordinate(values: Uint32Array | number[], index: number) {
  const value = values[index];
  if (value === undefined) throw new RangeError("Missing coordinate");
  return value;
}

function restoreOffsets(before: number[], after: number[]) {
  return (result: Uint32Array) => {
    if (result.length % 4 || result.length > 4 * maxLines) throw new Error("Invalid result length");
    let a = 0, b = 0;
    const ranges = new Uint32Array(result.length);
    for (let i = 0; i < result.length; i += 4) {
      const start = coordinate(result, i) / width, end = coordinate(result, i + 1) / width;
      const from = coordinate(result, i + 2) / width, to = coordinate(result, i + 3) / width;
      if (![start, end, from, to].every(Number.isInteger) ||
          start < a || (i > 0 && start === a) || from < b || start - a !== from - b ||
          start > end || from > to || end >= before.length || to >= after.length ||
          (start === end && from === to)) throw new Error("Invalid result range");
      ranges.set([coordinate(before, start), coordinate(before, end), coordinate(after, from), coordinate(after, to)], i);
      a = end;
      b = to;
    }
    if (before.length - a !== after.length - b) throw new Error("Incomplete result");
    return ranges;
  };
}
