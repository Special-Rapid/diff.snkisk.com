import assert from "node:assert/strict";
import test from "node:test";

import { changedBlocks, contextPage, contextRanges, pageSize, exportDifference, mergeBlock, preview } from "../src/engine.ts";

test("bounded excerpts never invent a replacement character at a UTF-8 boundary", async () => {
  const before = "猫" + "a".repeat(1022);
  const change = "x".repeat(4095) + "𩸽" + "tail";
  const after = "y".repeat(1023) + "犬";
  const prefix = new Blob([before]).size;
  const end = new Blob([before, change]).size;
  const excerpt = await preview(new Blob([before, change, after]), [prefix, end]);
  assert.equal(excerpt.changed, "x".repeat(4095));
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

test("common pages preserve every code point across boundaries", async () => {
  const text = "\uFEFF" + "a".repeat(4092) + "🌸" + "日".repeat(4097) + "\r\n";
  const blob = new Blob([text]);
  const pages = [];
  for (let i = 0; i * pageSize < blob.size; i++) pages.push(await contextPage(blob, i));
  assert.equal(pages.join(""), text);
});

test("shared context ends at neighboring edits including empty insertions", async () => {
  for (const mode of [2, 3]) {
    const input = new Blob(["a\nb\nc\nd\n"]);
    const ranges = mode === 2 ? [2,2,2,4, 4,6,6,8] :
      [0,2,0,2,0,2,0, 2,2,2,4,2,2,1, 2,4,4,6,2,4,0, 4,6,6,8,4,6,4, 6,8,8,10,6,8,0];
    const result = { mode, inputs: { base: input, left: input }, ranges: Uint32Array.from(ranges) };
    const edits = changedBlocks(result);
    const first = contextRanges(result, edits, 0);
    const second = contextRanges(result, edits, 1);
    assert.equal(await first.before.text(), "a\n");
    assert.equal(await first.after.text(), "b\n");
    assert.equal(await second.before.text(), "b\n");
    assert.equal(await second.after.text(), "d\n");
    const same = contextRanges(result, new Uint32Array(), 0);
    assert.equal(await same.before.text(), await input.text());
    assert.equal(same.after.size, 0);
  }
});
