import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getSchema } from "@tiptap/core";
import { DOMParser as PMParser, DOMSerializer, type Node as PMNode } from "@tiptap/pm/model";
import { Window } from "happy-dom";
import * as Y from "yjs";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, openPage, ROOT, running, signedIn, until } from "./helpers.ts";

const DIST = join(ROOT, "dist", "client");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A drawing as the editor stores it: a rectangle and one text label per word. */
const scene = (...labels: (string | Record<string, unknown>)[]) =>
  JSON.stringify({
    elements: [{ type: "rectangle", id: "r" }, ...labels.map((label, i) => ({ type: "text", id: `t${i}`, ...(typeof label === "string" ? { text: label, originalText: label } : label) }))],
  });

type Drawing = { id: string; src?: string; scene?: string };

function addDrawing(doc: Y.Doc, attrs: Drawing, at = doc.getXmlFragment("default").length) {
  const node = new Y.XmlElement("drawing");
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  doc.getXmlFragment("default").insert(at, [node]);
  return node;
}

function addText(doc: Y.Doc, text: string, name = "paragraph", attrs: Record<string, unknown> = {}) {
  const node = new Y.XmlElement(name);
  node.insert(0, [new Y.XmlText(text)]);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value as string);
  doc.getXmlFragment("default").push([node]);
}

type Instance = Awaited<ReturnType<typeof signedIn>>;

/** Changes a page body as an open editor does; it is saved once the connection closes. */
async function write(s: Instance, id: string, ...changes: ((doc: Y.Doc) => void)[]) {
  const connection = await s.collab.hocuspocus.openDirectConnection(id);
  for (const change of changes) await connection.transact(change);
  await connection.disconnect();
}

async function newPage(s: Instance, title = "Sketches") {
  const id = uuidv7();
  assert.equal((await s.send({ type: "page.create", id, parentId: null, title })).status, 200);
  return id;
}

/** The body of a page's Markdown: between the front matter and the sub-pages. */
const bodyOf = (markdown: string) => markdown.slice(markdown.indexOf("\n---", 4) + 4).split("\n\nSub-pages:")[0]!.trim();

/** A running server with an MCP client that may write. */
async function writer(t: TestContext) {
  const s = await running("pg8@example.org");
  const { key } = await createKey(s, "Helper", { write: true });
  const mcp = await mcpClient(s, { bearer: key });
  t.after(async () => {
    await mcp.close();
    for (const document of s.collab.hocuspocus.documents.values()) document.destroy();
    await s.close();
  });
  const body = async (id: string) => bodyOf((await mcp.call("read_page", { id })).text);
  /** The top-level elements of the stored body: name and attributes. */
  const blocks = (id: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, (s.db.prepare("select doc from pages where id = ?").get(id) as { doc: Buffer }).doc);
    return doc.getXmlFragment("default").toArray().map((node) => ({ name: (node as Y.XmlElement).nodeName, ...(node as Y.XmlElement).getAttributes() }) as { name: string } & Partial<Drawing>);
  };
  return { s, mcp, body, blocks };
}

test("PG-8: neither the first-load JavaScript nor the page editor's chunk contains the drawing editor", () => {
  assert.ok(existsSync(DIST), "run `npm run build` before the tests");
  const assets = readdirSync(join(DIST, "assets")).filter((f) => f.endsWith(".js"));
  const source = (file: string) => readFileSync(join(DIST, "assets", file), "utf8");
  /** A file and everything it loads at once (static imports), not what it may load later. */
  const loaded = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const m of source(file).matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) loaded(m[1]!, seen);
    return seen;
  };
  // Two strings only Excalidraw's own code has.
  const isDrawingEditor = (file: string) => /excalidraw__canvas|application\/vnd\.excalidraw/.test(source(file));

  const html = readFileSync(join(DIST, "index.html"), "utf8");
  const first = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].flatMap((m) => [...loaded(m[1]!)]);
  const editor = assets.filter((f) => /^Editor-/.test(f));
  assert.ok(first.length > 0, "index.html loads a script");
  assert.equal(editor.length, 1, "the page editor is a chunk of its own");
  assert.ok(assets.some(isDrawingEditor), "the drawing editor is in the build");
  assert.deepEqual([...first, ...loaded(editor[0]!)].filter(isDrawingEditor), []);
});

test("PG-8: the built app serves the drawing editor's fonts itself, with their licences", async () => {
  const from = join(ROOT, "node_modules", "@excalidraw", "excalidraw", "dist", "prod", "fonts");
  const fonts = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".woff2")).sort();
  assert.ok(existsSync(join(DIST, "excalidraw", "fonts")), "the fonts are in the build");
  assert.ok(fonts(from).length > 0);
  assert.deepEqual(fonts(join(DIST, "excalidraw", "fonts")), fonts(from));
  const licence = readFileSync(join(DIST, "licenses", "excalidraw.txt"), "utf8");
  for (const family of readdirSync(from)) assert.match(licence, new RegExp(family === "Cascadia" ? "Cascadia Code" : family, "i"), family);
});

test("PG-8: read_page returns a drawing as ![Drawing](/files/<id>), and a search for a word in one of its labels finds the page", async (t) => {
  const { s, mcp, body } = await writer(t);
  const id = await newPage(s);
  const src = `/files/${uuidv7()}`;
  await write(s, id, (doc) => {
    addText(doc, "Before");
    addDrawing(doc, { id: uuidv7(), src, scene: scene("Warehouse", { text: "Forklift", isDeleted: true }, { text: "Deliv\nery", originalText: "Delivery" }) });
    addText(doc, "After");
  });
  assert.equal(await body(id), `Before\n\n![Drawing](${src})\n\nAfter`);
  assert.equal(bodyOf(await (await s.get(`/api/pages/${id}.md`)).text()), `Before\n\n![Drawing](${src})\n\nAfter`);

  const found = async (query: string) => (await mcp.call("search", { query })).text.includes(id);
  assert.equal(await found("warehouse"), true);
  assert.equal(await found("delivery"), true, "a label wrapped over two lines is found as it was typed");
  assert.equal(await found("forklift"), false, "a deleted label is not text of the page");
  const { plain_text } = s.db.prepare("select plain_text from pages where id = ?").get(id) as { plain_text: string };
  assert.equal(plain_text, "Before\nWarehouse\nDelivery\nAfter");
});

test("PG-8: a drawing that was never saved adds nothing to the Markdown, and a broken one does not stop a page from being saved", async (t) => {
  const { s, body } = await writer(t);
  const id = await newPage(s);
  await write(s, id, (doc) => {
    addText(doc, "Only text");
    addDrawing(doc, { id: uuidv7() });
    addDrawing(doc, { id: uuidv7(), scene: "{not json" });
    addDrawing(doc, { id: uuidv7(), src: "https://example.com/x.png", scene: '{"elements":[null,3,{"type":"text"}]}' });
  });
  assert.equal(await body(id), "Only text");
});

/** Parses HTML as a paste does, with the editor's schema. */
function paste(html: string): PMNode[] {
  const dom = new Window().document;
  dom.body.innerHTML = html;
  const found: PMNode[] = [];
  PMParser.fromSchema(getSchema(elementExtensions)).parse(dom.body as unknown as Node).descendants((node) => void (["drawing", "image"].includes(node.type.name) && found.push(node)));
  return found;
}

test("PG-8: a copied drawing keeps its picture and stays editable, with an id of its own", () => {
  const schema = getSchema(elementExtensions);
  const attrs = { id: uuidv7(), src: `/files/${uuidv7()}`, scene: scene('A "quoted" <label>') };
  const dom = new Window().document;
  const html = dom.createElement("div");
  html.append(DOMSerializer.fromSchema(schema).serializeNode(schema.node("drawing", attrs), { document: dom as unknown as Document }) as unknown as never);
  const [copy, ...rest] = paste(html.innerHTML);
  assert.equal(rest.length, 0);
  assert.equal(copy?.type.name, "drawing");
  assert.deepEqual({ ...copy.attrs, id: null }, { ...attrs, id: null });
  assert.match(copy.attrs.id as string, /^[0-9a-f-]{36}$/);
  assert.notEqual(copy.attrs.id, attrs.id);
});

test("PG-8: a pasted drawing never brings a picture from another site or a drawing that is broken or over 1 MB", () => {
  const src = `/files/${uuidv7()}`;
  const drawing = (picture: string, data: string) => {
    const dom = new Window().document;
    const div = dom.createElement("div");
    div.setAttribute("data-type", "drawing");
    div.setAttribute("data-src", picture);
    div.setAttribute("data-scene", data);
    return div.outerHTML;
  };
  assert.equal(paste(drawing(src, scene("ok")))[0]?.attrs.src, src);
  for (const [picture, data] of [
    ["https://example.com/x.png", scene("ok")],
    ["data:image/png;base64,AAAA", scene("ok")],
    [src, "{not json"],
    [src, '{"elements":"none"}'],
    [src, scene("x".repeat(1024 * 1024))],
  ] as const) {
    assert.deepEqual(paste(drawing(picture, data)), [], `${picture} ${data.slice(0, 20)}`);
  }
});

test("PG-8: Markdown never creates a drawing, not even with a drawing's HTML in it", (t) => {
  const src = `/files/${uuidv7()}`;
  const types = (markdown: string) => (markdownToDoc(markdown).content ?? []).map((node) => node.type);
  assert.deepEqual(types(`![Drawing](${src})`), ["image"]);
  // In a browser the Markdown parser also reads HTML.
  const window = new Window();
  const globals = globalThis as Record<string, unknown>;
  globals.window = window;
  t.after(() => delete globals.window);
  const html = `<div data-type="drawing" data-src="${src}" data-scene='{"elements":[]}'></div>`;
  assert.ok(!types(`Text\n\n${html}\n\nMore`).includes("drawing"));
});

test("PG-8: a tab from before drawings existed gets no page body, since its editor would delete them for everyone", async () => {
  const s = await openPage("old-tab@example.org");
  try {
    const connect = async (url: string) => {
      const socket = new WebSocket(url, { headers: { cookie: s.cookie, origin: "http://localhost:3000" } } as unknown as string[]);
      const received: unknown[] = [];
      socket.addEventListener("message", (event) => received.push(event.data));
      // It opens first, so the old tab says that it is offline and does not show an empty page as if it were the real one.
      await new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve);
        socket.addEventListener("error", reject);
      });
      const code = await new Promise<number>((resolve, reject) => {
        socket.addEventListener("close", (event) => resolve(event.code));
        setTimeout(() => reject(new Error("the connection stays open")), 2000).unref();
      });
      return { code, received };
    };
    for (const query of ["", "?elements=0", "?elements=x"]) assert.deepEqual(await connect(s.url + query), { code: 1008, received: [] }, query);
    await s.open(s.cookie);
  } finally {
    s.close();
  }
});

test("PG-8: targeted AI edits leave a drawing they do not touch as it is, and cannot change one", async (t) => {
  const { s, mcp, body, blocks } = await writer(t);
  const id = await newPage(s);
  const drawing = { id: uuidv7(), src: `/files/${uuidv7()}`, scene: scene("Plan") };
  const line = `![Drawing](${drawing.src})`;
  await write(s, id, (doc) => {
    addText(doc, "Intro", "heading", { level: 1 });
    addText(doc, "Before");
    addDrawing(doc, drawing);
    addText(doc, "After");
  });
  const kept = () => blocks(id).filter((block) => block.name === "drawing");
  const edit = (args: Record<string, unknown>) => mcp.call("edit_page", { id, ...args });
  const stored = [{ name: "drawing", ...drawing }];

  // Next to it, and with a match that reaches into the blank line before or after it.
  for (const [find, markdown] of [["Before", "Before it"], ["\n\nAfter", "\n\nAfter it"], ["Before it\n\n", "Right before\n\nit\n\n"]] as const) {
    const result = await edit({ mode: "replace_text", find, markdown });
    assert.equal(result.isError, false, `${find}: ${result.text}`);
    assert.deepEqual(kept(), stored, find);
  }
  // Around it, with its line repeated in the new text.
  assert.equal((await edit({ mode: "replace_text", find: `it\n\n${line}\n\nAfter`, markdown: `that\n\n${line}\n\nBehind` })).isError, false);
  assert.deepEqual(kept(), stored);
  assert.equal((await edit({ mode: "replace_section", heading: "Intro", markdown: `New start\n\n${line}\n\nNew end` })).isError, false);
  assert.deepEqual(kept(), stored);
  assert.equal(await body(id), `# Intro\n\nNew start\n\n${line}\n\nNew end`);
  assert.equal((await edit({ mode: "append", markdown: "More" })).isError, false);
  assert.deepEqual(kept(), stored);

  // A part of its line is not a place to edit.
  const refused = await edit({ mode: "replace_text", find: "![Drawing", markdown: "![Sketch" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^[^\n]*drawing[^\n]*\.$/i);
  assert.deepEqual(kept(), stored);

  // Replacing all of its line removes it, as with an image.
  assert.equal((await edit({ mode: "replace_text", find: line, markdown: "Gone" })).isError, false);
  assert.deepEqual(kept(), []);
});

test("PG-8: an edit next to a drawing that was never saved, which Markdown does not show, does not remove it", async (t) => {
  const { s, mcp, blocks } = await writer(t);
  const id = await newPage(s);
  await write(s, id, (doc) => {
    addText(doc, "Before");
    addDrawing(doc, { id: uuidv7() });
    addText(doc, "After");
  });
  assert.equal((await mcp.call("edit_page", { id, mode: "replace_text", find: "Before", markdown: "Earlier" })).isError, false);
  await mcp.call("edit_page", { id, mode: "replace_text", find: "Earlier\n\n", markdown: "" });
  assert.equal(blocks(id).filter((block) => block.name === "drawing").length, 1);

  // Nor does replacing the section around it: nobody could know that it is there.
  await write(s, id, (doc) => {
    addText(doc, "Plan", "heading", { level: 1 });
    addText(doc, "Old");
    addDrawing(doc, { id: uuidv7() });
  });
  const before = blocks(id);
  const refused = await mcp.call("edit_page", { id, mode: "replace_section", heading: "Plan", markdown: "New" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^[^\n]*drawing[^\n]*\.$/i);
  assert.deepEqual(blocks(id), before);
});

test("PG-8: edit_page with replace turns a drawing into a plain image of its last picture", async (t) => {
  const { s, mcp, blocks } = await writer(t);
  const id = await newPage(s);
  const src = `/files/${uuidv7()}`;
  await write(s, id, (doc) => addDrawing(doc, { id: uuidv7(), src, scene: scene("Plan") }));
  assert.equal((await mcp.call("edit_page", { id, mode: "replace", markdown: `Text\n\n![Drawing](${src})` })).isError, false);
  assert.deepEqual(blocks(id).map((block) => block.name), ["paragraph", "image"]);
  assert.equal(blocks(id)[1]?.src, src);
});

/** An instance with stored pictures; `left` says which of them still exist. */
async function withPictures(count: number) {
  const s = await signedIn("pg8-files@example.org", "Pia");
  const ids = Array.from({ length: count }, () => uuidv7());
  for (const id of ids) {
    const response = await s.app.request(`/api/files/${id}`, { method: "PUT", headers: { cookie: s.cookie }, body: PNG });
    assert.equal(response.status, 200);
  }
  const left = () => ids.map((id) => s.db.prepare("select 1 from files where id = ?").get(id) !== undefined);
  const purge = async (id: string) => {
    assert.equal((await s.send({ type: "page.delete", id })).status, 200);
    assert.equal((await s.send({ type: "page.purge", id })).status, 200);
  };
  return { s, ids, left, purge };
}

test("PG-8: replaced pictures stay until the page is deleted permanently, and then go with the current one", async () => {
  const { s, ids, left, purge } = await withPictures(4);
  const [first, second, third, other] = ids as [string, string, string, string];
  const id = await newPage(s);
  const setPicture = (file: string) => (doc: Y.Doc) => (doc.getXmlFragment("default").toArray().find((n) => (n as Y.XmlElement).nodeName === "drawing") as Y.XmlElement).setAttribute("src", `/files/${file}`);
  await write(s, id, (doc) => void addDrawing(doc, { id: uuidv7(), src: `/files/${first}`, scene: scene("a") }));
  // Two saves in quick succession: the page body is stored only after the second one.
  await write(s, id, setPicture(second), setPicture(third));
  const elsewhere = await newPage(s, "Elsewhere");
  await write(s, elsewhere, (doc) => void addDrawing(doc, { id: uuidv7(), src: `/files/${other}`, scene: scene("b") }));

  assert.deepEqual(left(), [true, true, true, true]);
  await purge(id);
  assert.deepEqual(left(), [false, false, false, true]);
  assert.deepEqual(s.db.prepare("select page_id, file_id from drawing_pictures").all(), [{ page_id: elsewhere, file_id: other }]);
});

test("PG-8: a picture that another page shows, or that one of its drawings had before, survives the permanent deletion", async () => {
  const { s, ids, left, purge } = await withPictures(3);
  const [shown, had, own] = ids as [string, string, string];
  const [id, copyShows, copyHad] = [await newPage(s), await newPage(s, "Shows it"), await newPage(s, "Had it")];
  await write(s, id, (doc) => {
    for (const file of ids) addDrawing(doc, { id: uuidv7(), src: `/files/${file}`, scene: scene("a") });
  });
  await write(s, copyShows, (doc) => {
    const image = new Y.XmlElement("image");
    image.setAttribute("src", `/files/${shown}`);
    doc.getXmlFragment("default").push([image]);
  });
  let drawing: Y.XmlElement | undefined;
  await write(s, copyHad, (doc) => void (drawing = addDrawing(doc, { id: uuidv7(), src: `/files/${had}`, scene: scene("a") })), () => drawing!.setAttribute("src", `/files/${uuidv7()}`));

  await purge(id);
  assert.deepEqual(left(), [true, true, false], own);
  // The last page that had it takes it along.
  await purge(copyHad);
  assert.deepEqual(left(), [true, false, false]);
});

test("PG-8: a picture is noted once for its page, however often the page is saved", async () => {
  const { s, ids } = await withPictures(1);
  const id = await newPage(s);
  await write(s, id, (doc) => void addDrawing(doc, { id: uuidv7(), src: `/files/${ids[0]}`, scene: scene("a") }));
  await write(s, id, (doc) => addText(doc, "More"));
  await until("the page is saved", () => (s.db.prepare("select plain_text from pages where id = ?").get(id) as { plain_text: string }).plain_text.includes("More"));
  assert.equal(s.db.prepare("select count(*) from drawing_pictures").pluck().get(), 1);
});
