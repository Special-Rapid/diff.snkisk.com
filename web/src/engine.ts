export type Mode = 2 | 3;
export type Revision = "base" | "left" | "right";
export type Range = [number, number];
export type Inputs = Record<Revision, Blob>;

export interface Comparison {
  mode: Mode;
  ranges: Uint32Array;
  inputs: Inputs;
  assisted?: boolean;
}

export interface Block {
  base: Range;
  left: Range;
  right: Range;
  kind: number;
}

function pair(ranges: Uint32Array, index: number): Range {
  const start = ranges[index], end = ranges[index + 1];
  if (start === undefined || end === undefined) throw new RangeError("Missing range");
  return [start, end];
}

export function mergeBlock(ranges: Uint32Array, index: number): Block {
  const offset = index * 7;
  const kind = ranges[offset + 6];
  if (kind === undefined) throw new RangeError("Missing merge block");
  return {
    base: pair(ranges, offset),
    left: pair(ranges, offset + 2),
    right: pair(ranges, offset + 4),
    kind,
  };
}

export async function compare(
  mode: Mode,
  inputs: Inputs,
  signal: AbortSignal,
  assist?: (body: Uint8Array<ArrayBuffer>, side: number) => Promise<Uint32Array | null>,
  fullText = false,
): Promise<Comparison> {
  signal.throwIfAborted();
  const revisions: Revision[] = mode === 2 ? ["left", "right"] : ["base", "left", "right"];
  const buffers = await Promise.all(revisions.map((revision) => inputs[revision].arrayBuffer()));
  signal.throwIfAborted();
  const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
  let assisted = false;
  const ranges = await new Promise<Uint32Array>((resolve, reject) => {
    function finish(callback: () => void) {
      signal.removeEventListener("abort", cancelled);
      worker.terminate();
      callback();
    }
    function cancelled() {
      finish(() => reject(signal.reason));
    }
    signal.addEventListener("abort", cancelled, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.body instanceof Uint8Array && assist) {
        const request = assist;
        assist = undefined;
        void request(data.body, data.side).catch(() => null).then((reply) => {
          if (!signal.aborted) worker.postMessage({ reply }, reply ? [reply.buffer] : []);
        });
      } else if (data.ranges instanceof Uint32Array) {
        assisted = data.assisted;
        finish(() => resolve(data.ranges));
      } else {
        finish(() => reject(new Error(data.error)));
      }
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message || "比較処理に失敗しました。")));
    worker.onmessageerror = () => finish(() => reject(new Error("比較結果を読み取れません。")));
    try {
      worker.postMessage({ mode, buffers, assist: !!assist, fullText }, buffers);
    } catch (error) {
      finish(() => reject(error));
    }
  });
  return { mode, ranges, inputs, assisted };
}

export function changedBlocks(result: Comparison): Uint32Array {
  const total = result.ranges.length / (result.mode === 2 ? 4 : 7);
  const indices = new Uint32Array(total);
  let count = 0;
  for (let index = 0; index < total; index += 1) {
    if (result.mode === 3 && result.ranges[index * 7 + 6] === 0) continue;
    indices[count] = index;
    count += 1;
  }
  return indices.subarray(0, count);
}

export function selectedRanges(result: Comparison, index: number): Record<Revision, Range> {
  if (result.mode === 2) {
    const offset = index * 4;
    return { base: [0, 0], left: pair(result.ranges, offset), right: pair(result.ranges, offset + 2) };
  }
  return mergeBlock(result.ranges, index);
}

export async function preview(input: Blob, [start, end]: Range) {
  const limit = 4096;
  const prefix = Math.max(0, start - 1024);
  const suffix = Math.min(input.size, end + 1024);
  const decode = async (begin: number, finish: number) => {
    const bytes = new Uint8Array(await input.slice(begin, finish).arrayBuffer());
    let first = 0;
    // The excerpt can begin in the middle of a UTF-8 code point.
    for (const byte of bytes) {
      if ((byte & 0xc0) !== 0x80) break;
      first += 1;
    }
    // Streaming mode with a local decoder omits an incomplete trailing code point.
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
    return decoder.decode(bytes.subarray(first), { stream: true });
  };
  return {
    before: (await decode(prefix, start)).split("\n").slice(-5).join("\n"),
    changed: await decode(start, Math.min(end, start + limit)),
    after: (await decode(end, suffix)).split("\n").slice(0, 5).join("\n"),
    truncated: end - start > limit,
  };
}

export function exportDifference(ranges: Uint32Array): Blob {
  const parts = ['{"unit":"utf8-bytes","columns":["beforeStart","beforeEnd","afterStart","afterEnd"],"changes":['];
  const chunkSize = 4096;
  for (let start = 0; start < ranges.length; start += chunkSize) {
    const chunk: string[] = [];
    const end = Math.min(start + chunkSize, ranges.length);
    for (let offset = start; offset < end; offset += 4) {
      chunk.push(JSON.stringify(Array.from(ranges.subarray(offset, offset + 4))));
    }
    parts.push((start > 0 ? "," : "") + chunk.join(","));
  }
  parts.push("]}");
  return new Blob(parts, { type: "application/json" });
}

export function download(source: Blob, filename: string) {
  const url = URL.createObjectURL(source);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
