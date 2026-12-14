import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initSync, verified_line_ranges as diff } from "../../target/web-wasm/diff_wasm.js";
import { planAssignment } from "../src/line-ids.ts";

initSync({ module: readFileSync(new URL("../../target/web-wasm/diff_wasm_bg.wasm", import.meta.url)) });
const bytes = (s) => new TextEncoder().encode(s);

test("job-local IDs preserve line identity, BOM, CRLF and missing final LF", () => {
  const samples = ["abcdefghij\n", "\uFEFFabcdefghij\n", "abcdefghij\r\n", "日本語😀", "abcdefghij\n".repeat(4)];
  for (const a of samples) for (const b of samples) {
    const pair = [bytes(a), bytes(b)];
    const { side, body, restore } = planAssignment(pair);
    assert.equal(side, 1);
    const split = new DataView(body.buffer).getUint32(0) + 4;
    assert.match(new TextDecoder().decode(body.subarray(4)), /^(?:[0-9a-f]{6}\n)+$/);
    const ranges = diff(body.subarray(4, split), body.subarray(split), 100);
    assert.deepEqual(restore(ranges), diff(...pair, 100));
  }
});

test("choose one eligible pair and keep oversize or inefficient cases local", () => {
  const a = bytes("example line\n");
  const b = bytes("longer example line\n");
  assert.equal(planAssignment([a, a, b]).side, 2);
  assert.equal(planAssignment([a, b, a]).side, 1);
  assert.equal(planAssignment([a, bytes(""), b]).side, 2);
  assert.equal(planAssignment([bytes("x"), bytes("y")]), undefined);
  assert.equal(planAssignment([a, bytes("x".repeat(10_000_001))]), undefined);
  assert.equal(planAssignment([a, bytes("example line\n".repeat(65_537))]), undefined);
  assert.equal(planAssignment([a, bytes("example line\n".repeat(65_536))]).body.length, 458763);
  assert.throws(() => planAssignment([a, Uint8Array.of(255, 255, 255, 255, 255, 255, 255)]));
});

test("reject malformed returned ID offsets before mapping into the original", () => {
  const { restore } = planAssignment([bytes("example line\n"), bytes("example line\nsecond line\n")]);
  for (const data of [[], [0], [0, 1, 0, 14], [7, 0, 7, 14], [0, 14, 0, 21],
    [0, 0, 0, 0], [0, 7, 7, 14], [0, 7, 0, 14, 0, 7, 0, 14]]) {
    assert.throws(() => restore(Uint32Array.from(data)));
  }
});
