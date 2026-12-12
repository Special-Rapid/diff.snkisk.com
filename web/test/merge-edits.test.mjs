import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  initSync,
  merge_verified_edits as combine,
  verified_line_ranges as diff,
  verified_merge_ranges as merge,
} from "../../target/web-wasm/diff_wasm.js";

initSync({ module: readFileSync(new URL("../../target/web-wasm/diff_wasm_bg.wasm", import.meta.url)) });
const bytes = (s) => new TextEncoder().encode(s);
const limit = 100;

test("independent comparisons preserve every conflict and byte offset", () => {
  const samples = ["", "a", "a\n", "\n", "b\na\n", "a\nb\n", "a\na\n", "a\nx\nb\n",
    "\uFEFF日\r\n😀", "\uFEFF日\r\n", "😀\na\n", "a\n😀"].map(bytes);
  for (const base of samples) {
    for (const left of samples) {
      for (const right of samples) {
        const a = diff(base, left, limit);
        const b = diff(base, right, limit);
        assert.deepEqual(combine(base, left, right, a, b, limit), merge(base, left, right, limit));
      }
    }
  }
});

test("reject malformed, partial, out-of-order, redundant and stale edits", () => {
  const base = bytes("a\nb\n");
  const side = bytes("x\nb\n");
  for (const invalid of [
    [], [0, 2, 0], [0, 1, 0, 1], [0, 2, 0, 4294967295], [2, 0, 0, 2],
    [0, 2, 0, 2, 0, 2, 0, 2], [0, 2, 0, 2, 2, 4, 2, 4], [2, 4, 2, 4],
  ]) {
    assert.throws(() => combine(base, side, base, invalid, [], limit));
    assert.throws(() => combine(base, base, side, [], invalid, limit));
  }
  assert.throws(() => combine(base, base, base, [], [], 1));
  assert.throws(() => combine(base, base, Uint8Array.of(255), [], [0, 4, 0, 1], limit));
});
