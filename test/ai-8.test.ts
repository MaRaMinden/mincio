import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { editPage, type Writer } from "../src/server/write.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import type { TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, running } from "./helpers.ts";

const schema = getSchema(elementExtensions);

/** The body of a read_page answer: between the front matter and the sub-pages. */
function bodyOf(markdown: string): string {
  const end = markdown.indexOf("\n---", 4);
  return markdown.slice(end + 4).split("\n\nSub-pages:")[0]!.trim();
}

/** A server, an MCP client with a write key named "Helper", and shortcuts for pages and their stored state. */
async function writer() {
  const s = await running();
  const { key } = await createKey(s, "Helper", { write: true });
  const mcp = await mcpClient(s, { bearer: key });
  const { hocuspocus } = s.collab;
  const page = async (markdown: string, title = "Notes") => {
    const { text } = await mcp.call("create_page", { title, markdown });
    return text.match(/\/p\/([0-9a-f-]{36})/)![1]!;
  };
  const body = async (id: string) => bodyOf((await mcp.call("read_page", { id })).text);
  const marker = async (id: string) =>
    ((await (await s.get("/api/pages")).json()) as { pages: TreePage[] }).pages.find((p) => p.id === id)?.aiEditedBy ?? null;
  /** Edits the page and expects it to work. */
  const edit = async (id: string, args: Record<string, unknown>) => {
    const result = await mcp.call("edit_page", { id, ...args });
    assert.equal(result.isError, false, result.text);
    assert.equal(result.text, `Updated [Notes](/p/${id}).`);
  };
  /** Everything a failed edit must leave alone. */
  const stored = (id: string) => s.db.prepare("select doc, plain_text, updated_at, ai_edited_by from pages where id = ?").get(id);
  /** Expects a one-sentence error that changes nothing: not the body, the time of the last change or the marker. */
  const refused = async (id: string, args: Record<string, unknown>, message?: string | RegExp) => {
    s.db.prepare("update pages set ai_edited_by = null where id = ?").run(id);
    const before = stored(id);
    const result = await mcp.call("edit_page", { id, ...args });
    assert.equal(result.isError, true, `expected an error, got: ${result.text}`);
    assert.match(result.text, /^[^\n]+[.]$/);
    if (typeof message === "string") assert.equal(result.text, message);
    else if (message) assert.match(result.text, message);
    assert.deepEqual(stored(id), before);
    assert.equal(hocuspocus.documents.get(id)?.getConnectionsCount() ?? 0, 0, "the connection is closed again");
  };
  const done = async () => {
    await mcp.close();
    // Also after a failed test: nothing may keep the process running.
    for (const document of hocuspocus.documents.values()) document.destroy();
    await s.close();
  };
  return { s, mcp, hocuspocus, page, body, marker, edit, refused, stored, done };
}

const text = (t: string, ...marks: string[]): JSONContent => ({ type: "text", text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const para = (...content: (string | JSONContent)[]): JSONContent => ({ type: "paragraph", content: content.map((c) => (typeof c === "string" ? text(c) : c)) });

/** Swaps the whole body for these blocks, as an editor would store them. */
async function write(hocuspocus: Awaited<ReturnType<typeof writer>>["hocuspocus"], id: string, blocks: JSONContent[]) {
  const connection = await hocuspocus.openDirectConnection(id);
  await connection.transact((doc) => prosemirrorJSONToYXmlFragment(schema, { type: "doc", content: blocks }, doc.getXmlFragment("default")));
  await connection.disconnect();
}

/** A person's open editor: its own Yjs document. What it changes is under way until `send`. */
async function editor(hocuspocus: Awaited<ReturnType<typeof writer>>["hocuspocus"], id: string) {
  const connection = await hocuspocus.openDirectConnection(id);
  const server = connection.document!;
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(server));
  const fragment = mine.getXmlFragment("default");
  return {
    fragment,
    /** The text of the n-th top-level block. */
    text: (n: number) => (fragment.get(n) as Y.XmlElement).get(0) as Y.XmlText,
    /** Sends what was typed to the server, and gets what the server has. */
    sync: async () => {
      const update = Y.encodeStateAsUpdate(mine, Y.encodeStateVector(server));
      await connection.transact((doc) => Y.applyUpdate(doc, update));
      Y.applyUpdate(mine, Y.encodeStateAsUpdate(server, Y.encodeStateVector(mine)));
    },
    close: () => connection.disconnect(),
  };
}

const LONG = "# Plan\n\nWe start in **March** with a pilot.\n\n- Book the room\n- Invite *everyone*\n  - also Ada\n\n1. First\n2. Second\n\n```js\n# not a heading\nrun();\n```\n\nThe end.";

test("AI-8: replace_text changes exactly the matched text and leaves the rest of the body identical in read_page", async () => {
  const { page, body, edit, done } = await writer();
  try {
    for (const [find, markdown] of [
      ["pilot", "small test"],
      ["ilo", "ayloa"],
      ["**March**", "*April*"],
      ["Marc", "Monarc"],
      ["Invite *everyone*", "Invite [Ada](https://ada.example)"],
      ["also Ada", "also **Bob**"],
      ["Second", "Last"],
      ["run();", "stop(); // **now**"],
      ["# not a heading", "# still `not` a heading"],
      ["# Plan", "## Plan B"],
      ["The end.", "The end.\n\nReally."],
      ["start in **March** with", "begin with"],
      ["room\n- Invite", "table\n- Call"],
      ["We start in **March** with a pilot.\n\n- Book", "We wait.\n\n- Cancel"],
      ["The end.", "## Outlook\n\n- one\n- two"],
    ] as const) {
      const id = await page(LONG);
      assert.equal(await body(id), LONG);
      await edit(id, { mode: "replace_text", find, markdown });
      assert.equal(await body(id), LONG.replace(find, () => markdown), JSON.stringify(find));
    }
  } finally {
    await done();
  }
});

test("AI-8: replace_text with an empty markdown deletes the matched text", async () => {
  const { page, body, edit, done } = await writer();
  try {
    for (const find of [" with a pilot", "\n\nThe end.", "- Book the room\n", " *everyone*", "We start in **March** with a pilot.\n\n"]) {
      const id = await page(LONG);
      await edit(id, { mode: "replace_text", find, markdown: "" });
      assert.equal(await body(id), LONG.replace(find, ""), JSON.stringify(find));
    }
    const id = await page("Only this.");
    await edit(id, { mode: "replace_text", find: "Only this.", markdown: "" });
    assert.equal(await body(id), "");
  } finally {
    await done();
  }
});

test("AI-8: a find that occurs 0 times or more than once returns its one-sentence error and changes nothing", async () => {
  const { page, refused, done } = await writer();
  try {
    const id = await page("Ask Ada. Then ask Ada again, says Ada.\n\nbaaab");
    const gone = "The text you gave to find does not occur in the body of this page; copy it exactly as read_page shows it, including case and Markdown.";
    await refused(id, { mode: "replace_text", find: "Bob", markdown: "x" }, gone);
    await refused(id, { mode: "replace_text", find: "ask ada", markdown: "x" }, gone);
    await refused(id, { mode: "replace_text", find: "Ada", markdown: "x" }, "The text you gave to find occurs 3 times; include more of the surrounding text so it occurs once.");
    // Overlapping places count too: which one is meant is not clear.
    await refused(id, { mode: "replace_text", find: "aa", markdown: "x" }, /occurs 2 times/);
  } finally {
    await done();
  }
});

test("AI-8: replace_text matches only the body, not the front matter or the sub-pages", async () => {
  const { mcp, page, refused, done } = await writer();
  try {
    const id = await page("Just text.");
    await mcp.call("create_page", { title: "Child", parent_id: id });
    assert.match((await mcp.call("read_page", { id })).text, /Sub-pages:\n\n- \[Child\]/);
    for (const find of ["kind: page", "title", "Sub-pages:", "Child", "---", "Just text.\n\nSub-pages"]) {
      await refused(id, { mode: "replace_text", find, markdown: "x" }, /does not occur/);
    }
  } finally {
    await done();
  }
});

test("AI-8: replace_text finds text with the escapes read_page shows and keeps other special characters", async () => {
  const { hocuspocus, page, body, edit, done } = await writer();
  try {
    // Text that Markdown would read as something else, and a space at the end, as while typing.
    const id = await page("x");
    await write(hocuspocus, id, [para("# no heading, 2 * 3 < 7 & `code` at https://x.example now ")]);
    const before = await body(id);
    assert.equal(before, "# no heading, 2 \\* 3 &lt; 7 &amp; \\`code\\` at https://x.example now");
    await edit(id, { mode: "replace_text", find: "now", markdown: "later" });
    await edit(id, { mode: "replace_text", find: "2 \\* 3 &lt; 7", markdown: "2 * 3 < 8" });
    assert.equal(await body(id), before.replace("now", "later").replace("&lt; 7", "&lt; 8"));
    const [block] = hocuspocusBlocks(await storedDoc(hocuspocus, id));
    assert.equal(block, '<paragraph># no heading, 2 * 3 < 8 & `code` at https://x.example later </paragraph>', "still a paragraph, no link, the space kept");
  } finally {
    await done();
  }
});

async function storedDoc(hocuspocus: Awaited<ReturnType<typeof writer>>["hocuspocus"], id: string) {
  const connection = await hocuspocus.openDirectConnection(id);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(connection.document!));
  await connection.disconnect();
  return doc;
}
const hocuspocusBlocks = (doc: Y.Doc) => doc.getXmlFragment("default").toArray().map((block) => block.toString());

test("AI-8: Markdown that means something else inside its line stays text there", async () => {
  const { page, body, edit, done } = await writer();
  try {
    const cases: [string, string, string, string][] = [
      ["Say hello there.", "hello", "# hi", "Say # hi there."],
      ["Say hello there.", "hello", "- hi", "Say - hi there."],
      ["Say hello there.", "hello", "one\n\ntwo", "Say one\n\ntwo there."],
      ["Say hello there.", "Say", "# Say", "# Say hello there."],
      ["- a\n- b", "a", "1. a", "- 1. a\n- b"],
      ["7. seven\n8. eight", "eight", "acht", "7. seven\n8. acht"],
    ];
    for (const [before, find, markdown, after] of cases) {
      const id = await page(before);
      const result = await editOrRefusal(edit, id, { mode: "replace_text", find, markdown });
      if (result) assert.equal(await body(id), before, result);
      else assert.equal(await body(id), after);
      if (before.startsWith("Say") || before.startsWith("7")) assert.equal(result, null, `${find} -> ${markdown} works`);
    }
  } finally {
    await done();
  }
});

async function editOrRefusal(edit: Awaited<ReturnType<typeof writer>>["edit"], id: string, args: Record<string, unknown>): Promise<string | null> {
  try {
    await edit(id, args);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

test("AI-8: an edit that would change text around the match is refused", async () => {
  const { hocuspocus, page, refused, done } = await writer();
  try {
    const cuts = /would also change text around it/;
    let id = await page("Some **bold words** here.");
    await refused(id, { mode: "replace_text", find: "words** here", markdown: "x" }, cuts);
    id = await page("- a\n- b\n- c");
    // An image cannot stand inside a list item: editors would drop it.
    await refused(id, { mode: "replace_text", find: "b", markdown: `![x](/files/${uuidv7()})` }, cuts);
    // Two lists next to each other would become one when read again.
    const list = (t: string): JSONContent => ({ type: "bulletList", content: [{ type: "listItem", content: [para(t)] }] });
    await write(hocuspocus, id, [list("a"), list("b")]);
    await refused(id, { mode: "replace_text", find: "a\n\n- b", markdown: "c\n\n- d" }, cuts);
  } finally {
    await done();
  }
});

const SECTIONS = "# Report\n\nIntro.\n\n## Decisions\n\nOld one.\n\n### Details\n\n- old\n\n## **Open** questions\n\nNone.\n\n```\n## Decisions\n```\n\n# Annex\n\nLast words.";

test("AI-8: replace_section replaces what is under a heading, up to the next heading of the same or a higher level, and keeps the heading", async () => {
  const { page, body, edit, done } = await writer();
  try {
    const cases: [string, string, string][] = [
      ["Decisions", "New one.\n\n- x\n- y", SECTIONS.replace("Old one.\n\n### Details\n\n- old", "New one.\n\n- x\n- y")],
      ["Details", "Nothing.", SECTIONS.replace("- old", "Nothing.")],
      ["Report", "Short.", "# Report\n\nShort.\n\n# Annex\n\nLast words."],
      ["Annex", "New last words.\n\n## More", SECTIONS.replace("Last words.", "New last words.\n\n## More")],
      // The heading's text without its formatting, or as read_page shows it; spaces around it do not count.
      ["Open questions", "Many.", SECTIONS.replace(/None\.[^]*```(?=\n\n# Annex)/, "Many.")],
      [" **Open** questions ", "Many.", SECTIONS.replace(/None\.[^]*```(?=\n\n# Annex)/, "Many.")],
      ["Decisions", "", SECTIONS.replace("Old one.\n\n### Details\n\n- old\n\n", "")],
      ["Annex", "", SECTIONS.replace("\n\nLast words.", "")],
    ];
    for (const [heading, markdown, after] of cases) {
      const id = await page(SECTIONS);
      assert.equal(await body(id), SECTIONS);
      await edit(id, { mode: "replace_section", heading, markdown });
      assert.equal(await body(id), after, heading);
    }
    // An empty section gets content.
    const id = await page("# A\n\n# B");
    await edit(id, { mode: "replace_section", heading: "A", markdown: "Filled." });
    assert.equal(await body(id), "# A\n\nFilled.\n\n# B");
  } finally {
    await done();
  }
});

test("AI-8: an unknown or duplicated heading returns its error and changes nothing", async () => {
  const { page, refused, done } = await writer();
  try {
    const id = await page("## Summary\n\na\n\n## Decisions\n\nb\n\n## Open questions\n\nc\n\n```\n# In code\n```");
    const list = "Headings: Summary, Decisions, Open questions.";
    await refused(id, { mode: "replace_section", heading: "Next steps", markdown: "x" }, `No heading 'Next steps' in this page. ${list}`);
    await refused(id, { mode: "replace_section", heading: "summary", markdown: "x" }, `No heading 'summary' in this page. ${list}`);
    await refused(id, { mode: "replace_section", heading: "In code", markdown: "x" }, `No heading 'In code' in this page. ${list}`);
    const twice = await page("# A\n\nx\n\n## Notes\n\ny\n\n# B\n\n## Notes\n\nz");
    await refused(twice, { mode: "replace_section", heading: "Notes", markdown: "x" }, "The heading 'Notes' occurs 2 times in this page; use replace_text for this change, or rename one of them first.");
    const none = await page("Only text.");
    await refused(none, { mode: "replace_section", heading: "A", markdown: "x" }, "This page has no headings; use replace_text or append.");
    // The list stays short on a huge page.
    const huge = await page(Array.from({ length: 400 }, (_, i) => `# Heading ${i} ${"long ".repeat(40)}`).join("\n\n"));
    const result = await refusal(() => refused(huge, { mode: "replace_section", heading: "h".repeat(1500), markdown: "x" }, /and 3\d\d more\.$/));
    assert.equal(result, null);
  } finally {
    await done();
  }
});

const refusal = async (run: () => Promise<void>) => run().then(() => null, (error: Error) => error.message);

test("AI-8: find and heading go only with their own mode, and append and replace still need markdown", async () => {
  const { page, body, edit, refused, done } = await writer();
  try {
    const id = await page("# A\n\nText.");
    await refused(id, { mode: "replace_text", markdown: "x" }, /needs find/);
    await refused(id, { mode: "replace_section", markdown: "x" }, /needs heading/);
    await refused(id, { find: "Text", markdown: "x" }, /replace_text/);
    await refused(id, { mode: "replace", find: "Text", markdown: "x" }, /replace_text/);
    await refused(id, { mode: "replace_text", find: "Text", heading: "A", markdown: "x" }, /replace_section/);
    await refused(id, { mode: "replace_text", find: "", markdown: "x" }, /1 to 2000 characters/);
    await refused(id, { mode: "replace_text", find: "x".repeat(2001), markdown: "x" }, /1 to 2000 characters/);
    await refused(id, { mode: "replace_text", find: "Text" }, /markdown must be text/);
    await refused(id, { markdown: "" }, /1 to 100000 characters/);
    await refused(id, { mode: "replace", markdown: "" }, /1 to 100000 characters/);
    await refused(id, { mode: "rewrite", markdown: "x" }, "mode must be append, replace, replace_text or replace_section.");
    await edit(id, { markdown: "More." });
    assert.equal(await body(id), "# A\n\nText.\n\nMore.");
  } finally {
    await done();
  }
});

test("AI-8: half an emoji in find or markdown is refused, so the page never differs between server and browsers", async () => {
  const { mcp, page, body, edit, refused, done } = await writer();
  try {
    const id = await page("# A\n\nHi 😀 there");
    const half = "😀".slice(0, 1);
    const find = "find holds half of a character such as an emoji; send whole characters.";
    const markdown = "markdown holds half of a character such as an emoji; send whole characters.";
    await refused(id, { mode: "replace_text", find: `Hi ${half}`, markdown: "x" }, find);
    await refused(id, { mode: "replace_text", find: `${"😀".slice(1)} there`, markdown: "x" }, find);
    await refused(id, { mode: "replace_text", find: "there", markdown: half }, markdown);
    await refused(id, { mode: "replace_section", heading: "A", markdown: half }, markdown);
    await refused(id, { markdown: half }, markdown);
    await refused(id, { mode: "replace", markdown: half }, markdown);
    assert.equal((await mcp.call("create_page", { title: "New", markdown: half })).text, markdown);
    // A heading is only compared, so half a character just matches nothing.
    await refused(id, { mode: "replace_section", heading: half, markdown: "x" }, /^No heading/);
    await edit(id, { mode: "replace_text", find: "😀", markdown: "🎉" });
    assert.equal(await body(id), "# A\n\nHi 🎉 there");
  } finally {
    await done();
  }
});

test("AI-8: blocks before and after a targeted edit keep their Yjs identity, also when blocks are added or removed in the middle", async () => {
  const { hocuspocus, page, edit, done } = await writer();
  try {
    for (const args of [
      { mode: "replace_text", find: "two", markdown: "2" },
      { mode: "replace_text", find: "two", markdown: "2\n\n2b\n\n- 2c" },
      { mode: "replace_text", find: "two\n\n", markdown: "" },
      { mode: "replace_section", heading: "H", markdown: "new\n\nnewer\n\nnewest" },
      { mode: "replace_section", heading: "H", markdown: "" },
    ]) {
      const id = await page("one\n\n# H\n\ntwo\n\n- item\n\n# End\n\nlast");
      const person = await editor(hocuspocus, id);
      const ids = (blocks: ReturnType<Y.XmlFragment["toArray"]>) => blocks.map((b) => JSON.stringify((b as Y.XmlElement)._item!.id));
      const before = ids(person.fragment.toArray());
      await edit(id, args);
      await person.sync();
      const after = ids(person.fragment.toArray());
      assert.deepEqual(after.slice(0, 2), before.slice(0, 2), JSON.stringify(args));
      assert.deepEqual(after.slice(-2), before.slice(-2), JSON.stringify(args));
      await person.close();
    }
  } finally {
    await done();
  }
});

test("AI-8: what people type in other paragraphs while an edit is under way is kept", async () => {
  const { hocuspocus, page, body, edit, done } = await writer();
  try {
    const id = await page("first\n\n# H\n\nsecond\n\nthird");
    const ada = await editor(hocuspocus, id);
    const bob = await editor(hocuspocus, id);
    ada.text(0).insert(5, " typed by Ada");
    bob.text(3).insert(0, "typed by Bob ");
    await edit(id, { mode: "replace_text", find: "second", markdown: "2nd\n\n2nd b" });
    await ada.sync();
    await bob.sync();
    ada.text(0).insert(0, "again ");
    await edit(id, { mode: "replace_section", heading: "H", markdown: "all new" });
    await ada.sync();
    await ada.close();
    await bob.close();
    assert.equal(await body(id), "again first typed by Ada\n\n# H\n\nall new");
  } finally {
    await done();
  }
});

test("AI-8: what a person types in the same paragraph at the same moment is kept", async () => {
  const { hocuspocus, page, body, edit, done } = await writer();
  try {
    const id = await page("The meeting is on **Monday** at noon.\n\n- buy milk");
    const person = await editor(hocuspocus, id);
    person.text(0).insert(0, "Note: ");
    person.text(0).insert(person.text(0).length, " Bring cake.");
    const item = ((person.fragment.get(1) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    (item.get(0) as Y.XmlText).insert(8, " and eggs");
    await edit(id, { mode: "replace_text", find: "**Monday**", markdown: "**Tuesday**" });
    await edit(id, { mode: "replace_text", find: "milk", markdown: "bread" });
    await person.sync();
    await person.close();
    assert.equal(await body(id), "Note: The meeting is on **Tuesday** at noon. Bring cake.\n\n- buy bread and eggs");
  } finally {
    await done();
  }
});

test("AI-8: what a person types right before and right after the replaced text at the same moment stays on its side", async () => {
  const { hocuspocus, page, body, edit, done } = await writer();
  try {
    // Yjs orders text put in the same place by a random client id, so this needs several rounds.
    for (let i = 0; i < 12; i += 1) {
      const id = await page("Buy 😀milk today.");
      const person = await editor(hocuspocus, id);
      person.text(0).insert(10, " and eggs");
      person.text(0).insert(4, "fresh ");
      await edit(id, { mode: "replace_text", find: "😀milk", markdown: "bread" });
      await person.sync();
      await person.close();
      assert.match(await body(id), /^Buy fresh bread and eggs today\.$/);
    }
  } finally {
    await done();
  }
});

test("AI-8: an edit works on text typed a moment ago that is not saved yet", async () => {
  const { hocuspocus, page, body, edit, stored, done } = await writer();
  try {
    const id = await page("# Today\n\nSaved.");
    const person = await editor(hocuspocus, id);
    person.text(1).insert(6, " Just typed.");
    await person.sync();
    assert.doesNotMatch((stored(id) as { plain_text: string }).plain_text, /Just typed/, "not saved yet");
    await edit(id, { mode: "replace_text", find: "Just typed.", markdown: "Edited." });
    await person.sync();
    person.text(1).insert(0, "Now: ");
    await person.sync();
    await edit(id, { mode: "replace_text", find: "Now: Saved. Edited", markdown: "Fine" });
    await person.close();
    assert.equal(await body(id), "# Today\n\nFine.");
  } finally {
    await done();
  }
});

test("AI-8: replace_text and replace_section set the AI marker, a later edit by a person clears it, and an edit that changes nothing does not set it", async () => {
  const { s, hocuspocus, page, marker, edit, done } = await writer();
  try {
    const id = await page("# A\n\nText.");
    const person = await editor(hocuspocus, id);
    const type = async () => {
      person.text(1).insert(0, "x");
      await person.sync();
      assert.equal(await marker(id), null, "a person's edit clears the marker");
    };
    await type();
    await edit(id, { mode: "replace_text", find: "Text", markdown: "Words" });
    assert.equal(await marker(id), "Helper");
    await person.sync();
    await type();
    await edit(id, { mode: "replace_text", find: "Words", markdown: "Words" });
    assert.equal(await marker(id), null);
    const events: unknown[] = [];
    const stop = s.events.subscribe((e) => events.push(e));
    await edit(id, { mode: "replace_section", heading: "A", markdown: "Other." });
    stop();
    assert.equal(await marker(id), "Helper");
    assert.deepEqual(events, [{ type: "tree" }]);
    await person.close();
  } finally {
    await done();
  }
});

test("AI-8: over many generated bodies, replace_text changes the match only or refuses and changes nothing", async () => {
  const { s, hocuspocus, page, stored, done } = await writer();
  try {
    let seed = 119;
    const random = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % 65536 % n;
    const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
    let count = 0;
    /** Every word occurs once, so a word is always a valid find. */
    const word = () => `${pick(["apple", "río", "Straße", "k9", "😀ok"])}${(count += 1)}z`;
    const special = ["# ", "- ", "1. ", "`", "*", "_", "&", "<b>", "| a | b |", "https://x.example/", "\\", "[x](y)", "---", "!", " "];
    const line = (): JSONContent[] =>
      Array.from({ length: 1 + random(4) }, () => {
        const t = `${random(3) ? "" : pick(special)}${word()}${random(3) ? " " : pick(special)}`;
        return text(t, ...pick<string[]>([[], [], [], ["bold"], ["italic"], ["bold", "italic"]]));
      });
    const item = (type: string, depth: number): JSONContent => ({
      type,
      ...(type === "taskItem" ? { attrs: { checked: random(2) === 1 } } : {}),
      content: [para(...line()), ...(depth < 2 && !random(3) ? [list(depth + 1)] : [])],
    });
    const list = (depth = 0): JSONContent => {
      const [type, child] = pick([["bulletList", "listItem"], ["orderedList", "listItem"], ["taskList", "taskItem"]] as const);
      return { type, ...(type === "orderedList" ? { attrs: { start: 1 + random(12) } } : {}), content: Array.from({ length: 1 + random(3) }, () => item(child, depth)) };
    };
    const block = (): JSONContent =>
      pick([
        () => para(...line()),
        () => para(...line()),
        () => ({ type: "paragraph" }),
        () => ({ type: "heading", attrs: { level: 1 + random(3) }, content: line() }),
        () => list(),
        () => ({ type: "codeBlock", content: [text(`# ${word()}\n\n- ${word()}\n  ${word()}`)] }),
        () => ({ type: "horizontalRule" }),
      ])();
    const w: Writer = { db: s.db, hocuspocus, emit: () => {}, userId: s.userId, aiName: "Helper" };
    const read = async (id: string) => bodyOf(await (await s.get(`/api/pages/${id}.md`)).text());
    // A blank line that read_page writes as &nbsp; (the second empty paragraph in a row) is still a blank line.
    const blank = (markdown: string) => markdown.replace(/^&nbsp;$/gm, "");

    const id = await page("x");
    let edits = 0;
    for (let i = 0; i < 160; i += 1) {
      await write(hocuspocus, id, Array.from({ length: 1 + random(6) }, block));
      const before = await read(id);
      if (!before) continue;
      const words = before.match(/(?:apple|río|Straße|k9|😀ok)\d+z/g) ?? [];
      const plain = words.length > 0 && i % 2 === 0;
      const start = random(before.length);
      const find = plain ? pick(words) : before.slice(start, start + 1 + random(40));
      if (before.split(find).length !== 2 || /\p{Cs}/u.test(find)) continue;
      const markdown = plain ? word() : pick([word(), "", "**b** and *i*", "a\n\nb", "- l\n- m", "# h", "`c` & <d>", " ", "```\nx\n```"]);
      const was = stored(id);
      let error = "";
      await editPage(w, { id, mode: "replace_text", find, markdown } as Parameters<typeof editPage>[1]).catch((e: Error) => (error = e.message));
      const what = JSON.stringify({ before, find, markdown, after: await read(id), error });
      if (error) {
        assert.match(error, /would also change text around it|occurs \d+ times/, what);
        assert.deepEqual(stored(id), was, what);
        assert.equal(plain, false, `a word inside a line is always replaced: ${what}`);
        continue;
      }
      edits += 1;
      const at = before.indexOf(find);
      const after = blank(await read(id));
      const head = blank(before.slice(0, at)).trimEnd();
      const tail = blank(before.slice(at + find.length)).trimStart();
      assert.ok(after.startsWith(head) && after.endsWith(tail) && after.length >= head.length + tail.length, what);
      if (plain) assert.equal(after, blank(before.replace(find, () => markdown)), what);
    }
    assert.ok(edits > 90, `only ${edits} edits went through`);
  } finally {
    await done();
  }
});
