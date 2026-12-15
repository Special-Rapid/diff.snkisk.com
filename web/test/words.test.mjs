import assert from "node:assert/strict";
import test from "node:test";
import { wordDiff } from "../src/words.ts";

function marked(...texts) {
  const output = wordDiff(texts.map(changed => ({ changed, truncated: false })));
  assert.deepEqual(output.map(side => side.map(run => run.text).join("")), texts);
  return output.map(side => side.filter(run => run.changed).map(run => run.text).join(""));
}

test("Japanese words and independent three-way edits", () => {
  assert.deepEqual(marked("猫が好きです。", "犬が好きです。"), ["猫", "犬"]);
  assert.deepEqual(marked("red and blue", "pink and blue", "red and green"), ["redblue", "pink", "green"]);
});

test("insertion, deletion, repeated words and literal punctuation preserve source", () => {
  assert.deepEqual(marked("go go now", "go now"), ["go ", ""]);
  assert.deepEqual(marked("a b", "a new b"), ["", "new "]);
  assert.deepEqual(marked("", "<b>👩‍💻</b>\r\n"), ["", "<b>👩‍💻</b>\r\n"]);
  assert.deepEqual(marked("a b\n", "a  b\n"), [" ", "  "]);
});

test("never claim that a truncated or over-budget change matches", () => {
  assert.equal(wordDiff([{ changed: "x", truncated: true }, { changed: "x" }]), undefined);
  assert.equal(wordDiff([{ changed: "a ".repeat(900) }, { changed: "b ".repeat(900) }]), undefined);
});
