export type Side = "left" | "right";
export interface Line { number: number; text: string; offset: number; end: number }
export interface Row { left?: Line | undefined; right?: Line | undefined; change: number }
export interface Fold { start: number; count: number }

export function fits(text: string) {
  if (text.length > 180_000) return false;
  let lines = 0, width = 0;
  for (const char of text) {
    if (char === "\n") { lines++; width = 0; }
    else width++;
    if (lines > 2400 || width > 4096) return false;
  }
  return true;
}

// Keep byte boundaries for the engine and UTF-16 offsets for textarea edits.
function source(text: string) {
  const lines: Line[] = [];
  const encoder = new TextEncoder();
  const indices = new Map([[0, 0]]);
  let bytes = 0;
  for (let offset = 0; offset < text.length;) {
    const stop = text.indexOf("\n", offset);
    const end = stop === -1 ? text.length : stop + 1;
    const line = text.slice(offset, end);
    lines.push({ text: line.replace(/\n$/, ""), offset, end, number: lines.length + 1 });
    bytes += encoder.encode(line).length;
    indices.set(bytes, lines.length);
    offset = end;
  }
  function index(byte: number | undefined) {
    const result = byte === undefined ? undefined : indices.get(byte);
    if (result === undefined) throw Error("Missing line boundary");
    return result;
  }
  return { lines, index };
}

export function align(before: string, after: string, ranges: Uint32Array) {
  const a = source(before), b = source(after);
  const rows: Row[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  for (let k = 0; k < ranges.length; k += 4) {
    const start = a.index(ranges[k]), end = a.index(ranges[k + 1]);
    const next = b.index(ranges[k + 2]), stop = b.index(ranges[k + 3]);
    while (i < start) rows.push({ left: a.lines[i++], right: b.lines[j++], change: 0 });
    if (j !== next) throw Error("Unaligned ranges");
    removed += end - start;
    added += stop - next;
    while (i < end || j < stop) {
      rows.push({ left: i < end ? a.lines[i++] : undefined,
        right: j < stop ? b.lines[j++] : undefined, change: k / 4 + 1 });
    }
  }
  while (i < a.lines.length) rows.push({ left: a.lines[i++], right: b.lines[j++], change: 0 });
  return { rows, added, removed, changes: ranges.length / 4 };
}

export function visible(rows: Row[], only: boolean, expanded: Set<number>, unified: boolean) {
  const output: (Row | Fold)[] = [];
  for (let i = 0; i < rows.length;) {
    const start = i, change = rows[i]?.change;
    while (i < rows.length && rows[i]?.change === change) i++;
    if (change) {
      const group = rows.slice(start, i);
      if (unified) {
        for (const row of group) if (row.left) output.push({ left: row.left, change });
        for (const row of group) if (row.right) output.push({ right: row.right, change });
      } else output.push(...group);
      continue;
    }
    const from = start + (start && !only ? 3 : 0);
    const to = i - (i < rows.length && !only ? 3 : 0);
    if (to - from <= (only ? 0 : 2)) output.push(...rows.slice(start, i));
    else {
      output.push(...rows.slice(start, from), { start: from, count: to - from });
      if (expanded.has(from)) output.push(...rows.slice(from, to));
      output.push(...rows.slice(to, i));
    }
  }
  return output;
}
