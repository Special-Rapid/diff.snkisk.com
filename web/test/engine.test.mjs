import assert from "node:assert/strict";
import test from "node:test";

import { exportDifference, mergeBlock, preview } from "../src/engine.ts";

test("bounded excerpts never invent a replacement character at a UTF-8 boundary", async () => {
  const before = "猫" + "a".repeat(1022);
  const change = "x".repeat(4095) + "𩸽" + "tail";
  const after = "y".repeat(1023) + "犬";
  const prefix = new Blob([before]).size;
  const end = new Blob([before, change]).size;
  const excerpt = await preview(new Blob([before, change, after]), [prefix, end]);
  assert.equal(excerpt.before, "a".repeat(1022));
  assert.equal(excerpt.changed, "x".repeat(4095));
  assert.equal(excerpt.after, "y".repeat(1023));
  assert.equal(excerpt.truncated, true);
});

test("excerpts preserve an original BOM and replacement code point", async () => {
  const text = "\uFEFF猫\uFFFD";
  const blob = new Blob([text]);
  const excerpt = await preview(blob, [0, blob.size]);
  assert.equal(excerpt.changed, text);
  assert.equal(excerpt.truncated, false);
});

test("difference JSON preserves byte offsets across export chunks", async () => {
  for (const count of [0, 1, 1025]) {
    const flat = Uint32Array.from({ length: 4 * count }, (_, index) => index);
    const report = JSON.parse(await exportDifference(flat).text());
    assert.equal(report.changes.length, count);
    assert.deepEqual(report.changes.flat(), Array.from(flat));
  }
});

test("incomplete merge blocks cannot select a revision", () => {
  assert.throws(() => mergeBlock(new Uint32Array(6), 0), RangeError);
  assert.throws(() => mergeBlock(new Uint32Array(7), 1), RangeError);
  assert.equal(mergeBlock(new Uint32Array(7), 0).kind, 0);
});
