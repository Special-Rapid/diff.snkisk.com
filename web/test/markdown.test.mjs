import assert from "node:assert/strict";
import test from "node:test";
import { markdownExcerpt } from "../src/markdown.ts";

test("the Markdown preview creates read-only formatting", () => {
  assert.deepEqual(markdownExcerpt("# Draft\n\nA **change**\n\n3. item"), [
    { tag: "h4", children: [{ text: "Draft" }] },
    { tag: "p", children: [{ text: "A " }, { tag: "strong", children: [{ text: "change" }] }] },
    { tag: "ol", start: 3, children: [{ tag: "li", children: [{ text: "item" }] }] },
  ]);
});

test("links and images lose their destinations while raw markup stays text", () => {
  const source = "![illustration](/sample.png) [notes](https://example.invalid/notes)\n\n<div>Literal</div>";
  assert.deepEqual(markdownExcerpt(source), [
    { tag: "p", children: [{ text: "illustration" }, { text: " " }, { text: "notes" }] },
    { text: "<div>Literal</div>" },
  ]);
});

test("a partial block at the excerpt boundary is readable", () => {
  const source = "```text\nunfinished";
  assert.deepEqual(markdownExcerpt(source), [
    { tag: "pre", children: [{ tag: "code", children: [{ text: "unfinished" }] }] },
  ]);
});
