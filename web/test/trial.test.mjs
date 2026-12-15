import test from "node:test";
import assert from "node:assert/strict";
import { align, fits, visible } from "../src/rows.ts";
import { choose, splitEnabled } from "../src/trial.ts";

test("random cohorts survive overrides and offline recovery", async t => {
  const values = new Map();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true,
    value: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const roll = t.mock.method(Math, "random", () => 0.5);
  assert.equal(choose(null), "classic");
  assert.equal(choose("random"), "split");
  assert.equal(choose("classic"), "classic");
  roll.mock.mockImplementation(() => 0.49);
  assert.equal(choose("random"), "split");
  t.mock.method(globalThis, "fetch", async () => new Response("per-load"));
  assert.equal(await splitEnabled(), false);
  assert.equal(await splitEnabled(), false);
  assert.equal(choose("random"), "split");
  roll.mock.mockImplementation(() => 0.5);
  assert.equal(await splitEnabled(), true);
  assert.equal(roll.mock.callCount(), 4);
  roll.mock.mockImplementation(() => 0.49);
  values.clear();
  assert.equal(choose("per-load"), "classic");
  assert.equal(values.size, 0);
  assert.equal(choose("random"), "classic");
  roll.mock.mockImplementation(() => 0.5);
  assert.equal(await splitEnabled(), true);
  globalThis.fetch.mock.mockImplementation(async () => { throw Error("offline"); });
  assert.equal(await splitEnabled(), true);
  assert.equal(choose("random"), "classic");
});

test("byte ranges keep emoji and align insertions with empty space", () => {
  const left = "🌊\n古\n末", right = "🌊\n新\n追\n末";
  const {rows,added,removed} = align(left, right, Uint32Array.of(5,9,5,13));
  assert.deepEqual([added, removed], [2,1]);
  assert.deepEqual(rows.map(r => [r.left?.number,r.right?.number]), [[1,1],[2,2],[undefined,3],[3,4]]);
  assert.equal(right.slice(rows[2].right.offset,rows[2].right.end), "追\n");
  const changes = visible(rows,true,new Set(),true).filter(r=>r.change);
  assert.deepEqual(changes.map(r => r.left?.text ?? r.right.text), ["古","新","追"]);
  assert.equal(align("","a",Uint32Array.of(0,0,0,1)).removed,0);
});

test("expanding common lines retains original indices and text", () => {
  const a = "a\n".repeat(100) + "x";
  const { rows } = align(a, a.slice(0,-1)+"y", Uint32Array.of(200,201,200,201));
  const [fold] = visible(rows,false,new Set(),false);
  assert.equal(fold.count,97);
  assert.deepEqual(visible(rows,false,new Set([fold.start]),false).slice(1),rows);
  assert.equal(fits(a),true);
  assert.equal(fits("a\n".repeat(2500)),false);
  assert.equal(fits("あ".repeat(4097)),false);
});
