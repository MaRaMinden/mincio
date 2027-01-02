import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { DOMParser as PMParser, type Node as PMNode } from "@tiptap/pm/model";
import { Window } from "happy-dom";
import { elementExtensions } from "../src/shared/elements.ts";

const NODES = new Set(["doc", "paragraph", "heading", "text", "hardBreak", "bulletList", "orderedList", "listItem", "taskList", "taskItem", "codeBlock", "horizontalRule"]);
const MARKS = new Set(["bold", "italic", "link"]);

/** What the editor's paste handler does: parse the clipboard HTML with the editor schema. */
function paste(html: string): PMNode {
  const schema = getSchema(elementExtensions);
  const dom = new Window().document;
  dom.body.innerHTML = html;
  return PMParser.fromSchema(schema).parse(dom.body as unknown as Node);
}

test("PG-2: pasting HTML that contains a <script> tag and a table yields only plain text and allowed elements", () => {
  const doc = paste(
    `<h1>Title</h1><script>alert("evil")</script><style>p{color:red}</style>` +
      `<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apple</td><td>3</td></tr></table>` +
      `<blockquote>Quoted</blockquote><h5>Small</h5><p><u>under</u> <strong>bold</strong> <em>it</em> ` +
      `<a href="https://example.com/ok">ok</a> <a href="javascript:alert(1)">bad</a></p>`,
  );
  const nodes = new Set<string>();
  const marks = new Set<string>();
  const links: string[] = [];
  doc.descendants((node) => {
    nodes.add(node.type.name);
    for (const mark of node.marks) {
      marks.add(mark.type.name);
      if (mark.type.name === "link") links.push(String(mark.attrs.href));
    }
  });
  for (const name of nodes) assert.ok(NODES.has(name), `node ${name} is not allowed`);
  for (const name of marks) assert.ok(MARKS.has(name), `mark ${name} is not allowed`);
  const text = doc.textContent;
  for (const kept of ["Title", "Name", "Qty", "Apple", "3", "Quoted", "Small", "under", "bold"]) assert.ok(text.includes(kept), `${kept} is kept`);
  assert.ok(!text.includes("alert"), "script text is gone");
  assert.ok(!text.includes("color:red"), "style text is gone");
  assert.deepEqual(links, ["https://example.com/ok"], "javascript: links lose their link");
});

test("PG-2: headings keep levels 1 to 3 and lists, tasks, code blocks and dividers survive a paste", () => {
  const doc = paste(
    `<h1>a</h1><h2>b</h2><h3>c</h3><ul><li>x</li></ul><ol><li>y</li></ol>` +
      `<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox"></label><div><p>t</p></div></li></ul>` +
      `<pre><code>code</code></pre><hr>`,
  );
  const seen = new Map<string, number>();
  doc.descendants((n) => void seen.set(n.type.name, (seen.get(n.type.name) ?? 0) + 1));
  assert.equal(seen.get("heading"), 3);
  for (const name of ["bulletList", "orderedList", "taskList", "taskItem", "codeBlock", "horizontalRule"]) assert.equal(seen.get(name), 1, name);
});

test("PG-2: a stored document with every element, mark and attribute loads into the schema with nothing lost", () => {
  const stored = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "pg-2-elements.json"), "utf8"));
  const schema = getSchema(elementExtensions);
  const doc = schema.nodeFromJSON(stored);
  doc.check();
  // Unknown attributes are dropped on load and new ones appear with their default: both change the JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(doc.toJSON())), stored);
  const nodes = new Set<string>(["doc"]);
  const marks = new Set<string>();
  doc.descendants((node) => {
    nodes.add(node.type.name);
    for (const mark of node.marks) marks.add(mark.type.name);
  });
  const extend = "add it to test/fixtures/pg-2-elements.json and raise ELEMENTS_VERSION";
  assert.deepEqual([...nodes].sort(), Object.keys(schema.nodes).sort(), `a new element: ${extend}`);
  assert.deepEqual([...marks].sort(), Object.keys(schema.marks).sort(), `a new mark: ${extend}`);
});
