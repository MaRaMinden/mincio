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
