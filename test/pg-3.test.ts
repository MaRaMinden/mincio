import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getSchema, type JSONContent } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import { elementExtensions } from "../src/shared/elements.ts";
import { docToMarkdown, markdownToDoc } from "../src/shared/markdown.ts";

const fixture = readFileSync(new URL("./fixtures/pg-3-all-elements.md", import.meta.url), "utf8").trimEnd();

test("PG-3: a Markdown file using every supported element converts to the editor format and back to identical Markdown", () => {
  const doc = markdownToDoc(fixture);
  const types = new Set<string>();
  const walk = (n: JSONContent) => {
    types.add(n.type ?? "");
    for (const m of n.marks ?? []) types.add(`mark:${m.type}`);
    n.content?.forEach(walk);
  };
  walk(doc);
  for (const t of ["heading", "paragraph", "bulletList", "orderedList", "taskList", "taskItem", "codeBlock", "horizontalRule", "image", "mark:bold", "mark:italic", "mark:link"]) {
    assert.ok(types.has(t), `the fixture produces ${t}`);
  }
  assert.equal(docToMarkdown(doc).trimEnd(), fixture);
});

test("PG-3: the converted document only contains nodes and marks of the PG-2 element list", () => {
  const schema = getSchema(elementExtensions);
  const doc = markdownToDoc(fixture + "\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> quote\n\n#### small\n\n`code` and ~~gone~~");
  PMNode.fromJSON(schema, doc).check();
});

test("PG-3: Markdown a page cannot hold (table, quote, h4, inline code, raw HTML, external image) becomes plain text", () => {
  const doc = markdownToDoc(
    "| Name | Qty |\n| - | - |\n| Apple | 3 |\n\n> Quoted\n\n#### Small\n\nUse `npm test` and ~~old~~.\n\n<div>raw</div>\n\n![x](https://evil.example/a.png)\n",
  );
  const text = JSON.stringify(doc);
  for (const kept of ["Apple", "Quoted", "Small", "npm test", "old"]) assert.ok(text.includes(kept), `${kept} is kept`);
  for (const gone of ['"table', '"blockquote', '"image"', "evil.example", '"code"', '"strike"']) assert.ok(!text.includes(gone), `${gone} is gone`);
});

test("PG-3: long text with many unclosed emphasis markers converts quickly and loses no text", () => {
  const text = (node: { text?: string; content?: unknown[] }): string => node.text ?? ((node.content ?? []) as (typeof node)[]).map(text).join("");
  const letters = (s: string) => s.replace(/[^a-z]/g, "");
  // The last three have closing markers too, which must not bring the slowness back.
  for (const [start, unit, end] of [["", "**a ", ""], ["", "_a ", ""], ["", "~~a ", ""], ["", "***a **b _c ", ""], ["", "**_a ", ""], ["", "**a _b ~~c ", "d~~ e_ f**"], ["**a** ", "*a ", "b*"]] as const) {
    const markdown = start + unit.repeat(Math.floor(20_000 / unit.length)) + end;
    const before = performance.now();
    const doc = markdownToDoc(markdown);
    const ms = performance.now() - before;
    assert.ok(ms < 500, `${JSON.stringify(unit)} took ${Math.round(ms)} ms`);
    assert.equal(letters(text(doc)), letters(markdown), unit);
  }
});

test("PG-3: a long text of thousands of short paragraphs converts quickly, the task lists in it included", () => {
  const markdown = ("Kurz.\n\n".repeat(100) + "- [ ] offen\n- [x] fertig\n\n").repeat(100).trimEnd();
  const before = performance.now();
  const doc = markdownToDoc(markdown);
  const ms = performance.now() - before;
  assert.ok(ms < 1_000, `took ${Math.round(ms)} ms`);
  assert.equal(doc.content!.filter((n) => n.type === "paragraph").length, 10_000);
  assert.equal(doc.content!.filter((n) => n.type === "taskList").length, 100);
});
