export interface Run {
  text: string;
  changed: boolean;
}

// Mark unmatched tokens on both sides. Reuse the base mask for the second
// comparison in three-way mode so a change on either side stays visible.
function compareTokens(a: string[], b: string[], left: Uint8Array, right: Uint8Array) {
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const stride = endB - start + 1;
  const cells = (endA - start + 1) * stride;
  if (cells > 1_000_000) return false;
  const lengths = new Uint16Array(cells);
  const at = (i: number, j: number) => (i - start) * stride + j - start;
  const length = (i: number, j: number) => lengths[at(i, j)] ?? 0;
  for (let i = endA - 1; i >= start; i--) {
    for (let j = endB - 1; j >= start; j--) {
      lengths[at(i, j)] = a[i] === b[j] ? 1 + length(i + 1, j + 1)
        : Math.max(length(i + 1, j), length(i, j + 1));
    }
  }
  let i = start, j = start;
  while (i < endA && j < endB) {
    if (a[i] === b[j]) { i++; j++; }
    else if (length(i + 1, j) >= length(i, j + 1)) left[i++] = 1;
    else right[j++] = 1;
  }
  left.fill(1, i, endA);
  right.fill(1, j, endB);
  return true;
}

function runs(tokens: string[], mask: Uint8Array) {
  const output: Run[] = [];
  tokens.forEach((text, i) => {
    const changed = mask[i] === 1;
    const last = output.at(-1);
    if (last?.changed === changed) last.text += text;
    else output.push({ text, changed });
  });
  return output;
}

export function wordDiff(parts: { changed: string; truncated: boolean }[]): Run[][] | undefined {
  if (typeof Intl.Segmenter !== "function" || parts.some(part => part.truncated)) return;
  const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
  const [base, ...others] = parts.map(part => Array.from(segmenter.segment(part.changed), token => token.segment));
  if (!base) return;
  const mask = new Uint8Array(base.length);
  const sides = [];
  for (const tokens of others) {
    const changes = new Uint8Array(tokens.length);
    if (!compareTokens(base, tokens, mask, changes)) return;
    sides.push(runs(tokens, changes));
  }
  return [runs(base, mask), ...sides];
}
