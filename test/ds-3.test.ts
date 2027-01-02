import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { openDatabase, type DB } from "../src/server/db.ts";
import { exportWorkspace } from "../src/server/export.ts";
import { storeFile } from "../src/server/files.ts";
import { applyMutation } from "../src/server/pages.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { ROOT, signedIn, tempDir } from "./helpers.ts";

const schema = getSchema(elementExtensions);
const ORIGIN = "http://localhost:3000"; // PUBLIC_URL of the test instance
const CREATED = "2026-12-01T10:00:00.000Z";
const MANIFEST = ".mincio-export";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A page id whose 8 characters in a file name are `short(n)`. */
const ID = (n: number) => `01900000-0000-7${n.toString(16).padStart(3, "0")}-8${n.toString(16).padStart(3, "0")}-000000000000`;
const short = (n: number) => `7${n.toString(16).padStart(3, "0")}8${n.toString(16).padStart(3, "0")}`;

/** An instance and helpers to fill it with fixed ids and times, and to export it. */
async function workspace() {
  const s = await signedIn("ds3@example.org", "Ada Lovelace");
  const send = (m: Mutation) => {
    applyMutation(s.db, m, s.userId);
    s.db.prepare("update pages set created_at = ?, updated_at = ?").run(CREATED, CREATED);
  };
  const setBody = (id: string, markdown: string) => {
    const doc = prosemirrorJSONToYDoc(schema, markdownToDoc(markdown), "default");
    s.db.prepare("update pages set doc = ? where id = ?").run(Buffer.from(Y.encodeStateAsUpdate(doc)), id);
  };
  const page = (n: number, title: string, { parent = null, body }: { parent?: number | null; body?: string } = {}) => {
    send({ type: "page.create", id: ID(n), parentId: parent === null ? null : ID(parent), title });
    if (body) setBody(ID(n), body);
    return ID(n);
  };
  const database = (n: number, title: string) => send({ type: "database.create", id: ID(n), parentId: null, title });
  const row = (n: number, databaseN: number, title: string) => send({ type: "row.create", id: ID(n), databaseId: ID(databaseN), title });
  const out = tempDir("export");
  const run = (dir = out) => exportWorkspace(s.db, dir, ORIGIN);
  return { ...s, send, setBody, page, database, row, out, run };
}

/** Every file below a folder with its content; images as hex, links as "-> target", empty folders as "folder/". */
function tree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (folder: string) => {
    const entries = readdirSync(join(dir, folder), { withFileTypes: true });
    if (!entries.length && folder) files[`${folder}/`] = "";
    for (const entry of entries) {
      const path = posix.join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isSymbolicLink()) files[path] = `-> ${readlinkSync(join(dir, path))}`;
      else files[path] = readFileSync(join(dir, path), /\.(png|jpg)$/.test(path) ? "hex" : "utf8");
    }
  };
  walk("");
  return files;
}

/** The Markdown files of an export, without the manifest and images. */
const markdownFiles = (dir: string) => Object.fromEntries(Object.entries(tree(dir)).filter(([path]) => path.endsWith(".md")));

/** The targets of the relative links and images in a Markdown file, as paths in the export. */
function targets(path: string, content: string): string[] {
  return [...content.matchAll(/\]\(([^()\s]+)\)/g)]
    .map((m) => m[1]!)
    .filter((href) => !/^(\/|https?:)/.test(href))
    .map((href) => posix.join(posix.dirname(path), decodeURIComponent(href)));
}

const cli = (dataDir: string, args: string[], env: Record<string, string> = {}) =>
  promisify(execFile)(process.execPath, [join(ROOT, "src/server/cli.ts"), ...args], { env: { ...process.env, DATA_DIR: dataDir, PUBLIC_URL: ORIGIN, ...env } });

/** Nested pages, two linked databases, two images (one unused) and a page in the trash. */
async function seeded() {
  const w = await workspace();
  const { send } = w;
  w.page(1, "Handbook");
  w.page(2, "Travel: how & why?", { parent: 1, body: `Back to [**Handbook**](/p/${ID(1)}).` });
  w.page(3, "packing list", { parent: 2 });
  w.page(9, "Old");
  w.database(5, "Companies");
  w.row(6, 5, "Zeta [GmbH]");
  w.row(8, 5, "acorn");
  w.database(7, "Contacts");
  w.row(10, 7, "Jane");
  for (const [n, name, propertyType] of [[100, "Note", "text"], [101, "Size", "number"], [102, "Stage", "select"], [103, "Since", "date"]] as const) {
    send({ type: "property.create", id: ID(n), databaseId: ID(5), name, propertyType });
  }
  send({ type: "relation.create", id: ID(104), pairId: ID(105), databaseId: ID(5), targetDatabaseId: ID(7), name: "People" });
  for (const [n, value] of [[100, "a | b\nc"], [101, "12.5"], [102, "Lead"], [103, "2026-12-24"]] as const) send({ type: "cell.set", rowId: ID(6), propertyId: ID(n), value });
  send({ type: "relation.link", propertyId: ID(104), rowId: ID(6), targetRowId: ID(10) });
  for (const n of [200, 201]) storeFile(w.db, ID(n), PNG, "image/png", w.userId);
  w.setBody(
    ID(1),
    `# Welcome\n\nSee [Travel](/p/${ID(2)}), [Zeta](${ORIGIN}/p/${ID(6)}) and [the old page](/p/${ID(9)}).\n\n![plan](/files/${ID(200)})`,
  );
  w.setBody(ID(6), "A good customer.");
  send({ type: "page.delete", id: ID(9) });
  w.db.prepare("update pages set ai_edited_by = 'Claude' where id = ?").run(ID(2));
  w.db.prepare("update pages set created_by = null where id = ?").run(ID(3));
  return w;
}

/** The first lines of a file's front matter. */
const front = (n: number, title: string, kind: string, more: string[] = [], author = '"Ada Lovelace"') =>
  ["---", `id: ${ID(n)}`, `title: ${JSON.stringify(title)}`, `kind: ${kind}`, `created_by: ${author}`, `created: ${CREATED}`, `updated: ${CREATED}`, ...more, "---", ""].join("\n");

test("DS-3: a seeded workspace gives exactly the expected tree of files and contents, without the trashed page", async () => {
  const w = await seeded();
  assert.deepEqual(w.run(), { pages: 8, images: 1 });
  const files: Record<string, string> = {
    [`Handbook (${short(1)}).md`]:
      front(1, "Handbook", "page") +
      `
# Welcome

See [Travel](Handbook%20%28${short(1)}%29/Travel%20how%20%26%20why%20%28${short(2)}%29.md), [Zeta](Companies%20%28${short(5)}%29/Zeta%20%5BGmbH%5D%20%28${short(6)}%29.md) and [the old page](/p/${ID(9)}).

![plan](files/${ID(200)}.png)

Sub-pages:

- [Travel: how & why?](Handbook%20%28${short(1)}%29/Travel%20how%20%26%20why%20%28${short(2)}%29.md)
`,
    [`Handbook (${short(1)})/Travel how & why (${short(2)}).md`]:
      front(2, "Travel: how & why?", "page", ['ai_edited_by: "Claude"']) +
      `
Back to [**Handbook**](../Handbook%20%28${short(1)}%29.md).

Sub-pages:

- [packing list](Travel%20how%20%26%20why%20%28${short(2)}%29/packing%20list%20%28${short(3)}%29.md)
`,
    [`Handbook (${short(1)})/Travel how & why (${short(2)})/packing list (${short(3)}).md`]: front(3, "packing list", "page", [], "null"),
    [`Companies (${short(5)}).md`]:
      front(5, "Companies", "database", [
        "properties:",
        '  "Note":',
        "    type: text",
        '  "Size":',
        "    type: number",
        '  "Stage":',
        "    type: select",
        '    options: ["Lead"]',
        '  "Since":',
        "    type: date",
        '  "People":',
        "    type: relation",
        `    target: "[Contacts](Contacts%20%28${short(7)}%29.md)"`,
        "rows: 2",
      ]) +
      `
| id | Name | Note | Size | Stage | Since | People |
| --- | --- | --- | --- | --- | --- | --- |
| ${ID(8)} | [acorn](Companies%20%28${short(5)}%29/acorn%20%28${short(8)}%29.md) |  |  |  |  |  |
| ${ID(6)} | [Zeta \\[GmbH\\]](Companies%20%28${short(5)}%29/Zeta%20%5BGmbH%5D%20%28${short(6)}%29.md) | a \\| b c | 12.5 | Lead | 2026-12-24 | [Jane](Contacts%20%28${short(7)}%29/Jane%20%28${short(10)}%29.md) |
`,
    [`Companies (${short(5)})/acorn (${short(8)}).md`]: front(8, "acorn", "row", [
      "properties:", '  "Note": ""', '  "Size":', '  "Stage": ""', '  "Since": ""', '  "People": []',
    ]),
    [`Companies (${short(5)})/Zeta [GmbH] (${short(6)}).md`]:
      front(6, "Zeta [GmbH]", "row", [
        "properties:",
        '  "Note": "a | b\\nc"',
        '  "Size": 12.5',
        '  "Stage": "Lead"',
        '  "Since": "2026-12-24"',
        '  "People":',
        `    - "[Jane](../Contacts%20%28${short(7)}%29/Jane%20%28${short(10)}%29.md)"`,
      ]) + "\nA good customer.\n",
    [`Contacts (${short(7)}).md`]:
      front(7, "Contacts", "database", ["properties:", '  "Companies":', "    type: relation", `    target: "[Companies](Companies%20%28${short(5)}%29.md)"`, "rows: 1"]) +
      `
| id | Name | Companies |
| --- | --- | --- |
| ${ID(10)} | [Jane](Contacts%20%28${short(7)}%29/Jane%20%28${short(10)}%29.md) | [Zeta \\[GmbH\\]](Companies%20%28${short(5)}%29/Zeta%20%5BGmbH%5D%20%28${short(6)}%29.md) |
`,
    [`Contacts (${short(7)})/Jane (${short(10)}).md`]: front(10, "Jane", "row", [
      "properties:", '  "Companies":', `    - "[Zeta \\\\[GmbH\\\\]](../Companies%20%28${short(5)}%29/Zeta%20%5BGmbH%5D%20%28${short(6)}%29.md)"`,
    ]),
    [`files/${ID(200)}.png`]: PNG.toString("hex"),
  };
  assert.deepEqual(tree(w.out), { ...files, [MANIFEST]: Object.keys(files).sort().map((path) => `${path}\n`).join("") });
});

test("DS-3: two exports of the same data are identical byte for byte, whatever the server's language and time zone", async () => {
  const w = await seeded();
  for (const [n, title] of [[20, "I"], [21, "ı"], [22, "i"], [23, "Ägypten"], [24, "Zebra"], [25, "zebra"], [26, "Öl"]] as const) {
    w.page(n, title, { parent: 1 });
    w.row(n + 10, 5, title);
  }
  w.run();
  const first = tree(w.out);
  w.run();
  assert.deepEqual(tree(w.out), first, "exporting again over the first one");
  for (const [LC_ALL, TZ] of [["tr_TR.UTF-8", "Asia/Tokyo"], ["sv_SE.UTF-8", "America/New_York"]]) {
    const dir = tempDir("export");
    await cli(w.dataDir, ["export", dir], { LC_ALL: LC_ALL!, LANG: LC_ALL!, TZ: TZ! });
    assert.deepEqual(tree(dir), first, LC_ALL);
  }
  for (const [path, content] of Object.entries(markdownFiles(w.out))) assert.ok(!content.includes("\r") && content.endsWith("\n"), path);
});

test("DS-3: a rename changes only the page's title, updated line, file and folder name, and the links to it and into its folder", async () => {
  const w = await seeded();
  w.run();
  const before = tree(w.out);
  applyMutation(w.db, { type: "page.rename", id: ID(2), title: "Trips" }, w.userId);
  const updated = w.db.prepare("select updated_at from pages where id = ?").pluck().get(ID(2)) as string;
  w.run();
  const folder = `Handbook (${short(1)})/`;
  const oldName = `Travel how & why (${short(2)})`;
  const newName = `Trips (${short(2)})`;
  const encoded = (name: string) => encodeURIComponent(name).replaceAll("(", "%28").replaceAll(")", "%29");
  const expected = Object.fromEntries(
    Object.entries(before).map(([path, content]) => [
      path.replace(folder + oldName, folder + newName),
      path === MANIFEST ? "" : content.replaceAll(encoded(oldName), encoded(newName)).replaceAll("[Travel: how & why?]", "[Trips]"),
    ]),
  );
  const own = `${folder}${newName}.md`;
  expected[own] = expected[own]!.replace('title: "Travel: how & why?"', 'title: "Trips"').replace(`updated: ${CREATED}`, `updated: ${updated}`).replace('ai_edited_by: "Claude"\n', ""); // AI-6: a person renamed it
  expected[MANIFEST] = Object.keys(expected).filter((path) => path !== MANIFEST).sort().map((path) => `${path}\n`).join("");
  assert.deepEqual(tree(w.out), expected);
});

test("DS-3: two pages with the same title get two file names, and links between pages resolve to the right files", async () => {
  const w = await workspace();
  w.page(1, "Notes", { body: `[the other](/p/${ID(2)}) [below](/p/${ID(3)})` });
  w.page(2, "Notes", { body: `[the first](/p/${ID(1)})` });
  w.page(3, "Notes", { parent: 2, body: `[up](/p/${ID(2)}) [first](/p/${ID(1)})` });
  w.run();
  const files = markdownFiles(w.out);
  const path = { 1: `Notes (${short(1)}).md`, 2: `Notes (${short(2)}).md`, 3: `Notes (${short(2)})/Notes (${short(3)}).md` };
  assert.deepEqual(Object.keys(files).sort(), Object.values(path).sort());
  assert.deepEqual(targets(path[1], files[path[1]]!), [path[2], path[3]]);
  assert.deepEqual(targets(path[2], files[path[2]]!), [path[1], path[3]], "the body and the list of sub-pages");
  assert.deepEqual(targets(path[3], files[path[3]]!), [path[2], path[1]]);
});

test("DS-3: pages in one folder whose ids share the 8 characters are named by their full ids, whatever their titles' case", async () => {
  const w = await workspace();
  const twin = (n: number) => `01900000-0000-7abc-8abc-${String(n).padStart(12, "0")}`;
  for (const [n, title] of [[1, "Notes"], [2, "notes"], [3, "Other"]] as const) w.send({ type: "page.create", id: twin(n), parentId: null, title });
  w.send({ type: "page.create", id: twin(4), parentId: twin(1), title: "Notes" });
  w.setBody(twin(4), `[a](/p/${twin(1)}) [b](/p/${twin(2)})`);
  w.run();
  const files = markdownFiles(w.out);
  const below = `Notes (${twin(1)})/Notes (7abc8abc).md`;
  assert.deepEqual(Object.keys(files).sort(), [`Notes (${twin(1)}).md`, below, `Other (${twin(3)}).md`, `notes (${twin(2)}).md`].sort());
  assert.deepEqual(targets(below, files[below]!), [`Notes (${twin(1)}).md`, `notes (${twin(2)}).md`]);
});

test("DS-3: file names are safe on every system, at most 255 bytes long, and links to them resolve", async () => {
  const w = await workspace();
  const titles: [title: string, name: string][] = [
    ["", "Untitled"],
    ["   ", "Untitled"],
    ["???", "Untitled"],
    ["..", "Untitled"],
    ["../../etc/passwd", "etc passwd"],
    [".git", "git"],
    ["CON", "CON"],
    ['a<b>c:d"e/f\\g|h?i*j', "a b c d e f g h i j"],
    ["tab\tline\nbell\x07end", "tab line bell end"],
    ["  Dr. No.  ", "Dr. No"],
    ["100% [done] #1 (really)", "100% [done] #1 (really)"],
    ["Cafe\u0301", "Caf\u00e9"],
    ["x".repeat(500), "x".repeat(241)],
    ["ü".repeat(500), "ü".repeat(120)],
    ["👩‍👩‍👧".repeat(60), "👩‍👩‍👧".repeat(13)],
    [`${"y".repeat(240)} z`, "y".repeat(240)],
  ];
  titles.forEach(([title], i) => w.page(i + 1, title));
  w.page(500, "Index", { body: titles.map((_, i) => `[x](/p/${ID(i + 1)})`).join("\n\n") });
  w.run();
  const files = markdownFiles(w.out);
  const expected = titles.map(([, name], i) => `${name} (${short(i + 1)}).md`);
  assert.deepEqual(Object.keys(files).sort(), [...expected, `Index (${short(500)}).md`].sort());
  assert.deepEqual(targets("Index.md", files[`Index (${short(500)}).md`]!), expected);
  for (const path of Object.keys(files)) assert.ok(Buffer.byteLength(path) <= 255, path);
  assert.ok(files[expected[7]!]!.includes(`title: ${JSON.stringify(titles[7]![0])}`), "the front matter has the title as it is");
});

test("DS-3: a title that would break a link, with line breaks, backticks or an address in <>, still gives links that work", async () => {
  const w = await workspace();
  const titles = ["one\n\ntwo", "a\r\n- b", "x `y", "z` w", "<https://example.org>"];
  w.page(1, "Parent");
  w.database(2, "Left");
  w.database(3, "Right");
  w.send({ type: "relation.create", id: ID(4), pairId: ID(5), databaseId: ID(2), targetDatabaseId: ID(3), name: "Links" });
  w.row(6, 2, "All");
  titles.forEach((title, i) => {
    w.page(10 + i, title, { parent: 1 });
    w.row(20 + i, 3, title);
    w.send({ type: "relation.link", propertyId: ID(4), rowId: ID(6), targetRowId: ID(20 + i) });
  });
  w.run();
  const files = markdownFiles(w.out);
  const marked = new MarkdownManager({ extensions: elementExtensions }).instance;
  /** The files a Markdown parser finds links to, after the front matter. */
  const parsed = (path: string) => {
    const found: string[] = [];
    marked.walkTokens(marked.lexer(files[path]!.split("---\n\n").slice(1).join("---\n\n")), (token) => {
      if (token.type === "link") found.push(posix.join(posix.dirname(path), decodeURIComponent(token.href as string)));
    });
    return found.sort();
  };
  const below = (folder: string) => Object.keys(files).filter((path) => path.startsWith(`${folder}/`)).sort();
  const [parent, left, right] = [`Parent (${short(1)})`, `Left (${short(2)})`, `Right (${short(3)})`];
  assert.equal(below(parent).length, titles.length);
  assert.deepEqual(parsed(`${parent}.md`), below(parent), "the list of sub-pages");
  assert.deepEqual(parsed(`${left}.md`), [...below(left), ...below(right)].sort(), "a relation cell");
  assert.ok(files[below(parent).find((path) => path.includes(short(10)))!]!.includes('title: "one\\n\\ntwo"'), "the front matter has the title as it is");
});

test("DS-3: only links to exported pages are rewritten: not those to trashed or unknown pages or other sites, nor text", async () => {
  const w = await workspace();
  w.page(1, "Target");
  w.page(2, "Trashed");
  w.send({ type: "page.delete", id: ID(2) });
  const kept = [`[t](/p/${ID(2)})`, `[u](/p/${ID(99)})`, `[o](https://example.org/p/${ID(1)})`, `[d](/p/${ID(1)}/more)`];
  const rewritten = [`[a](/p/${ID(1)})`, `[b](${ORIGIN}/p/${ID(1)})`, `[c](/p/${ID(1)}?filters=x)`];
  const code = `\`\`\`\n[code](/p/${ID(1)}) ![i](/files/${ID(3)})\n\`\`\``;
  w.page(4, "Links", { body: [...kept, ...rewritten, code].join("\n\n") });
  w.run();
  const target = `Target%20%28${short(1)}%29.md`;
  const body = markdownFiles(w.out)[`Links (${short(4)}).md`]!.split("---\n\n")[1];
  assert.equal(body, `${[...kept, `[a](${target})`, `[b](${target})`, `[c](${target})`, code].join("\n\n")}\n`);
});

test("DS-3: images of exported pages are written once with the ending of their type; unused ones are not, and a missing one keeps its link", async () => {
  const w = await workspace();
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 9]);
  storeFile(w.db, ID(200), PNG, "image/png", w.userId);
  storeFile(w.db, ID(201), JPEG, "image/jpeg", w.userId);
  storeFile(w.db, ID(202), PNG, "image/png", w.userId);
  w.page(1, "A", { body: `![](/files/${ID(200)})\n\n![](/files/${ID(299)})` });
  w.page(2, "B", { parent: 1, body: `![](/files/${ID(200)})\n\n![](/files/${ID(201)})` });
  w.page(3, "Gone", { body: `![](/files/${ID(202)})` });
  w.send({ type: "page.delete", id: ID(3) });
  assert.deepEqual(w.run(), { pages: 2, images: 2 });
  const files = tree(w.out);
  assert.deepEqual(Object.keys(files).filter((path) => path.startsWith("files/")), [`files/${ID(200)}.png`, `files/${ID(201)}.jpg`]);
  assert.equal(files[`files/${ID(201)}.jpg`], JPEG.toString("hex"));
  assert.ok(files[`A (${short(1)}).md`]!.includes(`![](files/${ID(200)}.png)\n\n![](/files/${ID(299)})`));
  assert.ok(files[`A (${short(1)})/B (${short(2)}).md`]!.includes(`![](../files/${ID(200)}.png)\n\n![](../files/${ID(201)}.jpg)`));
});

test("DS-3: pages, databases, rows and columns hidden from AI are exported like the others", async () => {
  const w = await workspace();
  w.page(1, "Team", { body: `See [Pay](/p/${ID(2)}).` });
  w.page(2, "Pay", { parent: 1, body: "Secret text" });
  w.database(3, "Deals");
  w.database(4, "People");
  w.send({ type: "property.create", id: ID(5), databaseId: ID(3), name: "Phone", propertyType: "text" });
  w.send({ type: "relation.create", id: ID(6), pairId: ID(7), databaseId: ID(3), targetDatabaseId: ID(4), name: "Contacts" });
  w.row(8, 3, "Acme");
  w.row(9, 4, "Ada");
  w.send({ type: "cell.set", rowId: ID(8), propertyId: ID(5), value: "555" });
  w.send({ type: "relation.link", propertyId: ID(6), rowId: ID(8), targetRowId: ID(9) });
  w.run();
  const visible = tree(w.out);
  for (const n of [2, 4, 8]) w.send({ type: "page.hideFromAi", id: ID(n), hidden: true });
  w.send({ type: "property.hideFromAi", id: ID(5), hidden: true });
  w.run();
  assert.deepEqual(tree(w.out), visible);
  const all = Object.values(visible).join("\n");
  for (const text of ["Secret text", '"Phone":', "555", "[Ada]", "[Pay]", "target:"]) assert.ok(all.includes(text), text);
});

test("DS-3: a drawing is exported as its picture; one that was never saved is left out", async () => {
  const w = await workspace();
  storeFile(w.db, ID(200), PNG, "image/png", w.userId);
  w.page(1, "Parent");
  w.page(2, "Plan", { parent: 1 });
  const scene = JSON.stringify({ elements: [{ type: "text", id: "t", text: "Label" }] });
  const drawing = (n: number, src: string | null) => ({ type: "drawing", attrs: { id: ID(n), src, scene } });
  const doc = prosemirrorJSONToYDoc(
    schema,
    { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Before" }] }, drawing(20, `/files/${ID(200)}`), drawing(21, null), drawing(22, `/files/${ID(299)}`)] },
    "default",
  );
  w.db.prepare("update pages set doc = ? where id = ?").run(Buffer.from(Y.encodeStateAsUpdate(doc)), ID(2));
  assert.deepEqual(w.run(), { pages: 2, images: 1 });
  const files = tree(w.out);
  assert.equal(files[`files/${ID(200)}.png`], PNG.toString("hex"));
  assert.ok(files[`Parent (${short(1)})/Plan (${short(2)}).md`]!.endsWith(`---\n\nBefore\n\n![Drawing](../files/${ID(200)}.png)\n\n\n\n![Drawing](/files/${ID(299)})\n`), "as in read_page, an empty drawing leaves only blank lines");
});

test("DS-3: a database's table holds every row and whole cells, sorted by title and then by id", async () => {
  const w = await workspace();
  w.database(1, "Big");
  w.send({ type: "property.create", id: ID(2), databaseId: ID(1), name: "Text", propertyType: "text" });
  const long = "word ".repeat(100).trim();
  for (let n = 300; n > 100; n--) w.row(n, 1, n % 2 ? "same" : `Row ${n}`);
  w.send({ type: "cell.set", rowId: ID(300), propertyId: ID(2), value: long });
  w.run();
  const lines = markdownFiles(w.out)[`Big (${short(1)}).md`]!.split("\n").filter((line) => line.startsWith("| 0190"));
  const even = Array.from({ length: 100 }, (_, i) => ID(102 + 2 * i));
  const odd = Array.from({ length: 100 }, (_, i) => ID(101 + 2 * i));
  assert.deepEqual(lines.map((line) => line.split(" | ")[0]!.slice(2)), [...even, ...odd]);
  assert.ok(lines[99]!.endsWith(`| ${long} |`));
  assert.equal(Object.keys(markdownFiles(w.out)).length, 201);
});

test("DS-3: a second export removes the files of pages deleted since, and keeps .git and everything else it did not write", async () => {
  const w = await seeded();
  w.run();
  const mine = { ".git/HEAD": "ref: refs/heads/main\n", ".git/config": "", "README.md": "about", [`Handbook (${short(1)})/my notes.md`]: "mine", "files/mine.png": "00" };
  for (const [path, content] of Object.entries(mine)) {
    mkdirSync(dirname(join(w.out, path)), { recursive: true });
    writeFileSync(join(w.out, path), path.endsWith(".png") ? Buffer.from(content, "hex") : content);
  }
  w.send({ type: "page.delete", id: ID(1) }); // with its sub-pages
  w.send({ type: "page.delete", id: ID(7) }); // Contacts
  w.run();
  const files = tree(w.out);
  const left = [`Companies (${short(5)}).md`, `Companies (${short(5)})/Zeta [GmbH] (${short(6)}).md`, `Companies (${short(5)})/acorn (${short(8)}).md`];
  assert.deepEqual(Object.keys(files).sort(), [...Object.keys(mine), ...left, MANIFEST].sort(), "no empty folder is left either");
  for (const [path, content] of Object.entries(mine)) assert.equal(files[path], content, path);
  assert.ok(!files[left[1]!]!.includes("Jane"));
});

test("DS-3: a page whose id has capital letters, which the API accepts, does not stand in the way of the next export", async () => {
  const w = await workspace();
  const id = ID(0xabc).toUpperCase();
  w.send({ type: "page.create", id, parentId: null, title: "Page" });
  w.run();
  const first = tree(w.out);
  assert.ok(first["Page (7ABC8ABC).md"]);
  w.run();
  assert.deepEqual(tree(w.out), first);
  w.send({ type: "page.delete", id });
  w.run();
  assert.deepEqual(tree(w.out), { [MANIFEST]: "" });
});

test("DS-3: a manifest someone changed cannot make the export delete anything but its own files inside the folder", async () => {
  const w = await workspace();
  w.page(1, "Page");
  const outside = tempDir("outside");
  const name = `Victim (${short(7)}).md`;
  writeFileSync(join(outside, name), "outside");
  mkdirSync(join(w.out, ".git"));
  writeFileSync(join(w.out, ".git", name), "git");
  writeFileSync(join(w.out, "README.md"), "mine");
  mkdirSync(join(w.out, `A folder (${short(8)}).md`));
  symlinkSync(outside, join(w.out, `Link (${short(9)})`));
  symlinkSync(join(outside, name), join(w.out, name));
  const relative = posix.relative(w.out, outside);
  const entries = ["README.md", `.git/${name}`, `${relative}/${name}`, join(outside, name), `Link (${short(9)})/${name}`, name, `A folder (${short(8)}).md`, "..", "", `..\\${name}`];
  writeFileSync(join(w.out, MANIFEST), entries.join("\n"));
  const before = tree(w.out);
  w.run();
  const { [`Page (${short(1)}).md`]: page, ...after } = tree(w.out);
  assert.ok(page);
  assert.deepEqual(after, { ...before, [MANIFEST]: `Page (${short(1)}).md\n` });
  assert.deepEqual(tree(outside), { [name]: "outside" });
});

test("DS-3: something in the way that the export did not write stops it before anything changes", async () => {
  const w = await workspace();
  w.page(1, "Old");
  w.page(2, "Parent");
  w.page(3, "Child", { parent: 2 });
  w.run();
  w.send({ type: "page.delete", id: ID(1) });
  w.page(4, "New");
  const file = join(w.out, `New (${short(4)}).md`);
  const folder = join(w.out, `Parent (${short(2)})`);
  const outside = tempDir("outside");
  const blockers: [string, () => void, string][] = [
    ["a file", () => writeFileSync(file, "mine"), file],
    ["a folder", () => mkdirSync(file), file],
    ["a link to a file", () => symlinkSync(join(outside, "x"), file), file],
    ["a link in place of a folder", () => (rmSync(folder, { recursive: true }), symlinkSync(outside, folder)), folder],
  ];
  for (const [what, block, path] of blockers) {
    block();
    const before = tree(w.out);
    assert.throws(() => w.run(), (error: Error) => error.message.includes(path) && /not written by an export/.test(error.message), what);
    assert.deepEqual(tree(w.out), before, what);
    assert.deepEqual(tree(outside), {}, what);
    rmSync(path, { recursive: true });
  }
  w.run();
  assert.deepEqual(Object.keys(markdownFiles(w.out)).sort(), [`New (${short(4)}).md`, `Parent (${short(2)}).md`, `Parent (${short(2)})/Child (${short(3)}).md`]);
});

test("DS-3: an export that stopped half-way is repaired by the next one", async () => {
  const w = await seeded();
  w.run();
  w.page(1000, "Zoo");
  w.send({ type: "page.rename", id: ID(1), title: "Manual" });
  w.send({ type: "page.delete", id: ID(7) });
  // An image that cannot be read stops the export while it writes: files/… comes after the pages that start with a capital.
  const read = w.db.prepare;
  w.db.prepare = ((sql: string) => {
    if (/select data/i.test(sql)) throw new Error("disk error");
    return read.call(w.db, sql);
  }) as DB["prepare"];
  assert.throws(() => w.run(), /disk error/);
  w.db.prepare = read;
  assert.ok(existsSync(join(w.out, `Zoo (${short(1000)}).md`)), "it stopped after it had started to write");
  writeFileSync(join(w.out, `Zoo (${short(1000)}).md`), "half of the fi");
  writeFileSync(join(w.out, `files/${ID(200)}.png`), "");
  w.page(1001, "Later");
  w.send({ type: "page.delete", id: ID(1000) });
  w.run();
  const fresh = tempDir("export");
  w.run(fresh);
  assert.deepEqual(tree(w.out), tree(fresh));
});

test("DS-3: the export is one consistent snapshot while the app writes", async () => {
  const w = await seeded();
  const app = openDatabase(w.dataDir);
  const read = w.db.prepare;
  let writes = 0;
  // Before every statement of the export, the app renames two pages to the same new title and adds a sub-page.
  w.db.prepare = ((sql: string) => {
    writes++;
    app.transaction(() => {
      app.prepare("update pages set title = ? where id in (?, ?)").run(`Version ${writes}`, ID(1), ID(10));
      applyMutation(app, { type: "page.create", id: ID(2000 + writes), parentId: ID(1), title: `Added ${writes}` }, w.userId);
    })();
    return read.call(w.db, sql);
  }) as DB["prepare"];
  w.run();
  w.db.prepare = read;
  app.close();
  assert.ok(writes > 3, "the app wrote while the export read");
  const files = markdownFiles(w.out);
  const all = Object.values(files).join("\n");
  const versions = new Set(all.match(/Version \d+/g));
  assert.equal(versions.size, 1, [...versions].join(", "));
  const n = Number([...versions][0]!.split(" ")[1]);
  assert.equal(Object.keys(files).filter((path) => path.includes("Added")).length, n, "as many added pages as at that moment");
  for (const [path, content] of Object.entries(files)) for (const target of targets(path, content)) assert.ok(existsSync(join(w.out, target)), `${path} -> ${target}`);
});

test("DS-3: a page body that cannot be read stops the export with an error that names the page, before the folder changes", async () => {
  const w = await seeded();
  w.run();
  const before = tree(w.out);
  w.send({ type: "page.rename", id: ID(1), title: "Manual" });
  w.db.prepare("update pages set doc = ? where id = ?").run(Buffer.from("not a document"), ID(3));
  assert.throws(() => w.run(), (error: Error) => error.message.includes(ID(3)) && error.message.includes("packing list"));
  assert.deepEqual(tree(w.out), before);
});

test("DS-3: a page nested so deeply that the system cannot hold its path stops the export before anything changes, and the error names it", async () => {
  const w = await workspace();
  w.page(1, "Old");
  w.run();
  w.send({ type: "page.delete", id: ID(1) });
  // Every level adds a folder name of 251 or 252 bytes; Linux takes paths of up to 4095 bytes, macOS 1023.
  const title = (n: number) => `${n} ${"x".repeat(300)}`;
  for (let n = 2; n <= 21; n++) w.page(n, title(n), { parent: n === 2 ? null : n - 1 });
  const before = tree(w.out);
  let named: number | undefined;
  assert.throws(
    () => w.run(),
    (error: Error) => {
      named = Number(/"(\d+) x+ \(\w{8}\)\.md"/.exec(error.message)?.[1]);
      return /too long/.test(error.message) && /nothing was changed/.test(error.message) && !error.message.includes("/");
    },
  );
  assert.deepEqual(tree(w.out), before);
  const fresh = join(tempDir("export"), "new");
  assert.throws(() => w.run(fresh), /too long/);
  assert.ok(!existsSync(fresh), "no folder was made");
  // The page it names is the first that does not fit: without it, everything above it is exported.
  assert.ok(named! > 2 && named! < 21, `${named}`);
  w.send({ type: "page.delete", id: ID(named!) });
  w.run();
  assert.equal(Object.keys(markdownFiles(w.out)).length, named! - 2);
});

test("DS-3: a page that is gone, but whose old file the system cannot reach by the folder's longer path, stops the export before anything changes", async () => {
  const w = await workspace();
  w.page(1, "Gone");
  for (let n = 2; n <= 16; n++) w.page(n, `${n} ${"x".repeat(300)}`, { parent: n === 2 ? null : n - 1 });
  const long = join(tempDir("export"), "y".repeat(200), "z".repeat(200));
  mkdirSync(long, { recursive: true });
  const short = join(tempDir("export"), "s");
  symlinkSync(long, short);
  w.run(short);
  const before = tree(short);
  w.send({ type: "page.delete", id: ID(16) });
  w.send({ type: "page.delete", id: ID(1) });
  w.page(17, "New");
  assert.throws(() => w.run(long), /^Error: The path of "16 x+ \(\w{8}\)\.md" is too long .*nothing was changed\..* folder with a shorter path\.$/);
  assert.deepEqual(tree(short), before);
  w.run(short);
  assert.equal(Object.keys(markdownFiles(short)).length, 15);
});

test("DS-3: cli export <dir> writes the export into a new folder and leaves the database as it is", async () => {
  const w = await seeded();
  w.run();
  w.db.close(); // everything is in mincio.db now
  const hash = () => createHash("sha256").update(readFileSync(join(w.dataDir, "mincio.db"))).digest("hex");
  const before = hash();
  const dir = join(tempDir("cli"), "new", "folder");
  const { stdout } = await cli(w.dataDir, ["export", dir]);
  assert.match(stdout, /8 pages and 1 image/);
  assert.deepEqual(tree(dir), tree(w.out));
  assert.equal(hash(), before);
  const wal = join(w.dataDir, "mincio.db-wal");
  assert.ok(!existsSync(wal) || statSync(wal).size === 0, "nothing was written");
  await assert.rejects(cli(w.dataDir, ["export"]), (error: { code: number; stderr: string }) => error.code === 2 && error.stderr.includes("export <dir>"));
});

test("DS-3: cli export refuses a missing database and one with pending or unknown migrations, and changes nothing", async () => {
  const refused = async (dataDir: string, message: RegExp) => {
    const dir = join(tempDir("cli"), "out");
    await assert.rejects(cli(dataDir, ["export", dir]), (error: { code: number; stderr: string }) => error.code === 1 && message.test(error.stderr) && !/\n\s+at /.test(error.stderr));
    assert.ok(!existsSync(dir));
  };
  const empty = tempDir("data");
  await refused(empty, /no database/i);
  assert.deepEqual(readdirSync(empty), []);
  const w = await workspace();
  w.db.prepare("insert into schema_migrations (name, applied_at) values ('9999_future.sql', '')").run();
  await refused(w.dataDir, /9999_future\.sql/);
  w.db.prepare("delete from schema_migrations where name in ('9999_future.sql', '0011_page_links.sql')").run();
  await refused(w.dataDir, /0011_page_links\.sql/);
  assert.equal(w.db.prepare("select count(*) from schema_migrations where name = '0011_page_links.sql'").pluck().get(), 0);
});
