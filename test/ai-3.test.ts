import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { plainText } from "../src/server/collab.ts";
import { applyMutation } from "../src/server/pages.ts";
import { pageMarkdown } from "../src/server/read.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import { createKey, running, type Running } from "./helpers.ts";

const schema = getSchema(elementExtensions);
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trimEnd();

const ID = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const PROJECTS = ID(1);
const ROADMAP = ID(2);
const NOTES = ID(3);
const OLD_IDEAS = ID(4);
const HANDBOOK = ID(5);
const BROKEN = ID(6);
const MISSING = ID(999);

/** Creates a page through the mutation queue's apply step, with a body written as Markdown. */
function addPage(s: Running, id: string, parentId: string | null, title: string, body: string | null, updated: string) {
  const userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  applyMutation(s.db, { type: "page.create", id, parentId, title }, userId);
  if (body !== null) {
    const ydoc = prosemirrorJSONToYDoc(schema, markdownToDoc(body), "default");
    s.db.prepare("update pages set doc = ?, plain_text = ? where id = ?").run(Buffer.from(Y.encodeStateAsUpdate(ydoc)), plainText(ydoc), id);
  }
  // Fixed timestamps, so the output can be compared with the reference files.
  s.db.prepare("update pages set created_at = ?, updated_at = ? where id = ?").run(updated, updated, id);
}

const HANDBOOK_BODY = Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1} of the handbook explains one small rule of how the team works together.`).join("\n\n");

/** The seeded workspace the reference files describe. */
function seed(s: Running) {
  addPage(
    s,
    PROJECTS,
    null,
    "Projects",
    `# Goals\n\nWe grow a **garden** together. See [Garden roadmap](/p/${ROADMAP}).\n\n- seeds\n- tools\n\nThis week:\n\n- [ ] water the plants\n\n![](/files/${ID(0xf1)})`,
    "2026-12-01T10:00:00.000Z",
  );
  addPage(s, ROADMAP, PROJECTS, "Garden roadmap", "## Spring\n\nLaunch plan for the garden in spring.", "2026-12-02T10:00:00.000Z");
  addPage(s, NOTES, null, "Notes", null, "2026-12-03T10:00:00.000Z");
  addPage(s, OLD_IDEAS, PROJECTS, "Old ideas", "A compost heap next to the garden.", "2026-12-04T10:00:00.000Z");
  addPage(s, HANDBOOK, null, "Handbook", HANDBOOK_BODY, "2026-12-05T10:00:00.000Z");
  const userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  applyMutation(s.db, { type: "page.delete", id: OLD_IDEAS }, userId);
}

let s: Running;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  assert.equal(result.content.length, 1);
  return { isError: result.isError === true, text: result.content[0]!.text };
}

async function ok(name: string, args: Record<string, unknown> = {}) {
  const r = await call(name, args);
  assert.equal(r.isError, false, r.text);
  return r.text;
}

async function error(name: string, args: Record<string, unknown> = {}) {
  const r = await call(name, args);
  assert.equal(r.isError, true, `expected a tool error, got: ${r.text}`);
  assert.ok(!/\n\s+at /.test(r.text), "no stack trace");
  return r.text;
}

before(async () => {
  s = await running();
  seed(s);
  const { key } = await createKey(s);
  client = new Client({ name: "suction-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
});

after(async () => {
  await client.close();
  await s.close();
});

// Check 1: each tool's output for a seeded workspace matches a stored reference file.

test("AI-3: read_page of a page matches its reference file (front matter, body, sub-pages; trashed sub-pages left out)", async () => {
  assert.equal(await ok("read_page", { id: PROJECTS }), fixture("ai-3-read-page.md"));
});

test("AI-3: read_page of a sub-page names its parent as a link in the front matter", async () => {
  const text = await ok("read_page", { id: ROADMAP });
  assert.ok(text.startsWith(`---\nid: ${ROADMAP}\ntitle: "Garden roadmap"\nkind: page\nparent: "[Projects](/p/${PROJECTS})"\nupdated: 2026-12-02T10:00:00.000Z\n---\n\n## Spring\n`), text);
});

test("AI-3: read_page without an id lists the top-level pages and matches its reference file", async () => {
  assert.equal(await ok("read_page"), fixture("ai-3-top-level.md"));
});

test("AI-3: search matches its reference file, best hit first, without pages in the trash", async () => {
  assert.equal(await ok("search", { query: "garden" }), fixture("ai-3-search.md"));
});

test("AI-3: search says \"No results.\" when nothing matches, also when only a trashed page would", async () => {
  assert.equal(await ok("search", { query: "zebra" }), "No results.");
  assert.equal(await ok("search", { query: "compost" }), "No results.");
});

test("AI-3: search respects limit", async () => {
  const lines = (await ok("search", { query: "garden", limit: 1 })).split("\n");
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.startsWith(`- [Garden roadmap](/p/${ROADMAP})`));
});

test("AI-3: read_page returns the same text as the server function AI-5 uses, cut to max_chars", async () => {
  assert.equal(await ok("read_page", { id: PROJECTS }), pageMarkdown(s.db, PROJECTS));
});

// Check 2: every error case named above returns its message.

test("AI-3: search errors: empty or too long query, limit out of range, unknown database", async () => {
  const QUERY = "query must be text of 1 to 200 characters; send a shorter or non-empty query.";
  const LIMIT = "limit must be a whole number from 1 to 50; leave it out to get 10 hits.";
  assert.equal(await error("search", { query: "" }), QUERY);
  assert.equal(await error("search", { query: "x".repeat(201) }), QUERY);
  assert.equal(await error("search", {}), QUERY);
  assert.equal(await error("search", { query: "garden", limit: 0 }), LIMIT);
  assert.equal(await error("search", { query: "garden", limit: 51 }), LIMIT);
  assert.equal(await error("search", { query: "garden", limit: 2.5 }), LIMIT);
  assert.equal(
    await error("search", { query: "garden", database_id: PROJECTS }),
    `Database ${PROJECTS} does not exist; leave database_id out or find the database with search.`,
  );
});

test("AI-3: read_page errors: unknown page, page in the trash, bad offset, bad max_chars", async () => {
  assert.equal(
    await error("read_page", { id: MISSING }),
    `Page ${MISSING} does not exist; use search or read_page without an id to find pages.`,
  );
  assert.equal(await error("read_page", { id: OLD_IDEAS }), `Page ${OLD_IDEAS} is in the trash; restore it in suction to read it.`);
  assert.equal(await error("read_page", { id: 42 }), "id must be the page id from a /p/<id> link; use search to find one.");
  assert.equal(await error("read_page", { id: PROJECTS, offset: -1 }), "offset must be a whole number of 0 or more; leave it out to start at the beginning.");
  const length = pageMarkdown(s.db, PROJECTS).length;
  assert.equal(
    await error("read_page", { id: PROJECTS, offset: length }),
    `offset ${length} is past the end of the page, which has ${length} characters; use a smaller offset.`,
  );
  const MAX = "max_chars must be a whole number from 100 to 32000; leave it out for 8000.";
  assert.equal(await error("read_page", { id: PROJECTS, max_chars: 32_001 }), MAX);
  assert.equal(await error("read_page", { id: PROJECTS, max_chars: 99 }), MAX);
});

test("AI-3: query_database says in one sentence that it is not available yet", async () => {
  assert.equal(
    await error("query_database", { database_id: PROJECTS }),
    "query_database is not available yet because suction has no databases yet; use search and read_page instead.",
  );
});

test("AI-3: an unexpected server error returns one sentence without a stack trace", async () => {
  applyMutation(s.db, { type: "page.create", id: BROKEN, parentId: NOTES, title: "Broken" }, (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id);
  s.db.prepare("update pages set doc = ? where id = ?").run(Buffer.from([1, 2, 3, 250, 251]), BROKEN);
  try {
    assert.equal(await error("read_page", { id: BROKEN }), "read_page failed because of an error on the server; try again later or tell the person who runs suction.");
  } finally {
    s.db.prepare("delete from pages where id = ?").run(BROKEN);
  }
});

// Check 3: no output exceeds its size limit.

const CONTINUE = /\n\n\(Cut off here; call read_page with offset (\d+) to read on\.\)$/;

test("AI-3: read_page cuts a long page at max_chars (default 8000) and names the offset to continue from", async () => {
  const full = pageMarkdown(s.db, HANDBOOK);
  assert.ok(full.length > 32_000, "the handbook is longer than the largest max_chars");
  const first = await ok("read_page", { id: HANDBOOK });
  assert.ok(first.length <= 8000, `default output has ${first.length} characters`);
  assert.match(first, CONTINUE);
  for (const max of [100, 1000, 32_000]) {
    const text = await ok("read_page", { id: HANDBOOK, max_chars: max });
    assert.ok(text.length <= max, `max_chars ${max}: output has ${text.length} characters`);
  }
});

test("AI-3: reading on from each named offset gives the complete page, with nothing lost or repeated", async () => {
  const full = pageMarkdown(s.db, HANDBOOK);
  let offset = 0;
  let joined = "";
  for (let i = 0; i < 100; i++) {
    const text = await ok("read_page", { id: HANDBOOK, offset, max_chars: 32_000 });
    const match = CONTINUE.exec(text);
    if (!match) {
      joined += text;
      break;
    }
    joined += text.slice(0, match.index);
    offset = Number(match[1]);
  }
  assert.equal(joined, full);
});

test("AI-3: a page that fits is returned whole, without a continue line", async () => {
  const text = await ok("read_page", { id: PROJECTS });
  assert.doesNotMatch(text, CONTINUE);
});

test("AI-3: search returns at most limit lines (at most 50), each snippet at most 200 characters", async () => {
  const t = await running("sizes@example.org");
  try {
    const userId = (t.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
    applyMutation(t.db, { type: "page.create", id: ID(100), parentId: null, title: "Nursery" }, userId);
    const long = `${"Seedlings need light and water every day. ".repeat(20)}`;
    for (let i = 1; i <= 60; i++) addPage(t, ID(100 + i), ID(100), `Bed ${i}`, `${long}\n\nThe seedling in bed ${i}. ${long}`, "2026-12-01T10:00:00.000Z");
    const { key } = await createKey(t);
    const c = new Client({ name: "suction-test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(t.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    try {
      for (const [limit, expected] of [[undefined, 10], [50, 50]] as const) {
        const result = (await c.callTool({ name: "search", arguments: limit ? { query: "seedling", limit } : { query: "seedling" } })) as { content: { text: string }[] };
        const lines = result.content[0]!.text.split("\n");
        assert.equal(lines.length, expected);
        for (const line of lines) {
          const snippet = /^- \[[^\]]+\]\(\/p\/[0-9a-f-]+\) · page · in Nursery: (.*)$/.exec(line);
          assert.ok(snippet, line);
          assert.ok(snippet[1]!.length <= 200, `snippet has ${snippet[1]!.length} characters`);
        }
      }
    } finally {
      await c.close();
    }
  } finally {
    await t.close();
  }
});
