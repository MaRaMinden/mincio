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
// M2: databases. Companies link to People; Archive is empty.
const COMPANIES = ID(0x10);
const PEOPLE = ID(0x11);
const ARCHIVE = ID(0x12);
const TRASHED_DB = ID(0x13);
const STATUS = ID(0x20);
const REVENUE = ID(0x21);
const WEBSITE = ID(0x22);
const CONTACTS = ID(0x23);
const CONTACTS_PAIR = ID(0x24);
const ROLE = ID(0x25);
const ACME = ID(0x30);
const GLOBEX = ID(0x31);
const INITECH = ID(0x32);
const UNTITLED = ID(0x33);
const PIPE = ID(0x34);
const TRASHED_ROW = ID(0x35);
const JANE = ID(0x40);
const BOB = ID(0x41);
const GONE = ID(0x42);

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
  seedDatabases(s, userId);
}

/** Two databases with a relation, five company rows and rows in the trash (M2). */
function seedDatabases(s: Running, userId: string) {
  const m = (mutation: Parameters<typeof applyMutation>[1]) => applyMutation(s.db, mutation, userId);
  m({ type: "database.create", id: COMPANIES, parentId: null, title: "Companies" });
  m({ type: "database.create", id: PEOPLE, parentId: null, title: "People" });
  m({ type: "database.create", id: ARCHIVE, parentId: null, title: "Archive" });
  m({ type: "database.create", id: TRASHED_DB, parentId: null, title: "Old database" });
  m({ type: "property.create", id: STATUS, databaseId: COMPANIES, name: "Status", propertyType: "select" });
  m({ type: "property.create", id: REVENUE, databaseId: COMPANIES, name: "Revenue", propertyType: "number" });
  m({ type: "property.create", id: WEBSITE, databaseId: COMPANIES, name: "Website", propertyType: "text" });
  m({ type: "relation.create", id: CONTACTS, pairId: CONTACTS_PAIR, databaseId: COMPANIES, targetDatabaseId: PEOPLE, name: "Contacts" });
  m({ type: "property.create", id: ROLE, databaseId: PEOPLE, name: "Role", propertyType: "text" });
  for (const [id, title] of [[JANE, "Jane Doe"], [BOB, "Bob Roe"], [GONE, "Gone Person"]] as const) m({ type: "row.create", id, databaseId: PEOPLE, title });
  const companies: [string, string][] = [[ACME, "Acme"], [GLOBEX, "Globex"], [INITECH, "Initech"], [UNTITLED, ""], [PIPE, "Pipe | Co"], [TRASHED_ROW, "Trashed Co"]];
  for (const [id, title] of companies) m({ type: "row.create", id, databaseId: COMPANIES, title });
  const set = (rowId: string, propertyId: string, value: string) => m({ type: "cell.set", rowId, propertyId, value });
  // Select options come in the order they are first used: Lead, Won, Lost.
  set(GLOBEX, STATUS, "Lead");
  set(ACME, STATUS, "Won");
  set(INITECH, STATUS, "Lost");
  set(UNTITLED, STATUS, "Won");
  set(TRASHED_ROW, STATUS, "Won");
  set(ACME, REVENUE, "120000");
  set(INITECH, REVENUE, "5000");
  set(UNTITLED, REVENUE, "800");
  set(PIPE, REVENUE, "2500");
  set(TRASHED_ROW, REVENUE, "999999");
  set(ACME, WEBSITE, "acme.example");
  set(GLOBEX, WEBSITE, "globex.example");
  set(PIPE, WEBSITE, "a|b\nc");
  for (const [rowId, targetRowId] of [[ACME, JANE], [ACME, BOB], [ACME, GONE], [GLOBEX, BOB]]) m({ type: "relation.link", propertyId: CONTACTS, rowId: rowId!, targetRowId: targetRowId! });
  m({ type: "page.delete", id: TRASHED_ROW });
  m({ type: "page.delete", id: GONE });
  m({ type: "page.delete", id: TRASHED_DB });
  // Fixed timestamps, so the output can be compared with the reference files; rows keep creation order by id.
  const stamp = s.db.prepare("update pages set updated_at = '2026-12-10T10:00:00.000Z', created_at = ? where id = ?");
  [COMPANIES, PEOPLE, ARCHIVE, TRASHED_DB, ACME, GLOBEX, INITECH, UNTITLED, PIPE, TRASHED_ROW, JANE, BOB, GONE].forEach((id, n) =>
    stamp.run(new Date(Date.UTC(2026, 11, 1, 10, 0, 0, n)).toISOString(), id),
  );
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
  client = new Client({ name: "mincio-test", version: "0" });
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
  assert.equal(await error("read_page", { id: OLD_IDEAS }), `Page ${OLD_IDEAS} is in the trash; restore it in mincio to read it.`);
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

test("AI-3: an unexpected server error returns one sentence without a stack trace", async () => {
  applyMutation(s.db, { type: "page.create", id: BROKEN, parentId: NOTES, title: "Broken" }, (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id);
  s.db.prepare("update pages set doc = ? where id = ?").run(Buffer.from([1, 2, 3, 250, 251]), BROKEN);
  try {
    assert.equal(await error("read_page", { id: BROKEN }), "read_page failed because of an error on the server; try again later or tell the person who runs mincio.");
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
    const c = new Client({ name: "mincio-test", version: "0" });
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

// M2: query_database and the front matter of rows and databases.

/** The ids in the first column of a query_database table, in order. */
const rowIds = (text: string) => [...text.matchAll(/^\| (01900000-[0-9a-f-]+) \|/gm)].map((m) => m[1]!);
const query = (args: Record<string, unknown>) => ok("query_database", { database_id: COMPANIES, ...args });

test("AI-3: query_database of a seeded database matches its reference file (id, Name, properties in column order, relation titles joined by \"; \", last line)", async () => {
  assert.equal(await query({}), fixture("ai-3-query-database.md"));
});

test("AI-3: query_database with filters and a sort given by property names, ignoring case, matches its reference file", async () => {
  const text = await query({
    filters: [
      { property: "status", op: "any_of", value: ["won", "LEAD"] },
      { property: "REVENUE", op: "gt", value: 700 },
    ],
    sort: { property: "revenue", direction: "desc" },
  });
  assert.equal(text, fixture("ai-3-query-database-filtered.md"));
});

test("AI-3: query_database applies each operator through property names (contains, equals, lt, gt, any_of, relation_contains, is_empty, is_not_empty)", async () => {
  const f = async (filter: Record<string, unknown>) => rowIds(await query({ filters: [filter] }));
  assert.deepEqual(await f({ property: "Website", op: "contains", value: "EXAMPLE" }), [ACME, GLOBEX]);
  assert.deepEqual(await f({ property: "Revenue", op: "equals", value: 5000 }), [INITECH]);
  assert.deepEqual(await f({ property: "Revenue", op: "lt", value: 1000 }), [UNTITLED]);
  assert.deepEqual(await f({ property: "Revenue", op: "gt", value: 2000 }), [ACME, INITECH, PIPE]);
  assert.deepEqual(await f({ property: "Status", op: "any_of", value: ["Lost", "Lead"] }), [GLOBEX, INITECH]);
  assert.deepEqual(await f({ property: "Contacts", op: "relation_contains", value: JANE }), [ACME]);
  assert.deepEqual(await f({ property: "Contacts", op: "relation_contains", value: BOB }), [ACME, GLOBEX]);
  assert.deepEqual(await f({ property: "Website", op: "is_empty" }), [INITECH, UNTITLED]);
  assert.deepEqual(await f({ property: "Contacts", op: "is_not_empty" }), [ACME, GLOBEX]);
  assert.deepEqual(await f({ property: "Revenue", op: "is_empty", value: "ignored" }), [GLOBEX]);
});

test("AI-3: query_database sorts by Name, the title, and by a property", async () => {
  assert.deepEqual(rowIds(await query({ sort: { property: "Name", direction: "asc" } })), [ACME, GLOBEX, INITECH, PIPE, UNTITLED]);
  assert.deepEqual(rowIds(await query({ sort: { property: "Revenue", direction: "asc" } })), [UNTITLED, PIPE, INITECH, ACME, GLOBEX]);
});

test("AI-3: query_database pages with limit and offset and names the slice in the last line (\"Rows 3–4 of 5.\")", async () => {
  const page = await query({ limit: 2, offset: 2 });
  assert.deepEqual(rowIds(page), [INITECH, UNTITLED]);
  assert.ok(page.endsWith("\n\nRows 3–4 of 5."), page);
  assert.ok((await query({ limit: 1, offset: 4 })).endsWith("\n\nRow 5 of 5."));
});

test("AI-3: query_database leaves out rows in the trash and links to them", async () => {
  const text = await query({});
  assert.ok(!text.includes("Trashed Co") && !text.includes("Gone Person"));
});

test("AI-3: query_database escapes \"|\" and line breaks so each row stays one table line", async () => {
  const text = await query({});
  assert.ok(text.includes("| Pipe \\| Co |  | 2500 | a\\|b c |  |"), text);
  assert.equal(text.split("\n").filter((l) => l.startsWith("| ")).length, 7);
});

test("AI-3: query_database says \"The database has no rows.\" or \"No rows match the filters.\"", async () => {
  assert.equal(await ok("query_database", { database_id: ARCHIVE }), "The database has no rows.");
  assert.equal(await query({ filters: [{ property: "Website", op: "contains", value: "zzz" }] }), "No rows match the filters.");
});

test("AI-3: read_page of a row matches its reference file (text, number, empty number, select, relation links in the front matter)", async () => {
  assert.equal(await ok("read_page", { id: ACME }), fixture("ai-3-read-row.md"));
  const globex = await ok("read_page", { id: GLOBEX });
  assert.ok(globex.includes('  "Status": "Lead"\n  "Revenue":\n  "Website": "globex.example"\n'), globex);
  const initech = await ok("read_page", { id: INITECH });
  assert.ok(initech.includes('properties:\n  "Status": "Lost"\n  "Revenue": 5000\n  "Website": ""\n  "Contacts": []\n---'), initech);
});

test("AI-3: read_page of a database matches its reference file (properties with types, options and target, and the row count)", async () => {
  assert.equal(await ok("read_page", { id: COMPANIES }), fixture("ai-3-read-database.md"));
  assert.ok((await ok("read_page", { id: ARCHIVE })).includes("properties: {}\nrows: 0\n---"));
});

test("AI-3: read_page of a row and a database returns the same text as the server function AI-5 uses", async () => {
  for (const id of [ACME, COMPANIES]) assert.equal(await ok("read_page", { id }), pageMarkdown(s.db, id));
});

// Check 2 (M2): errors.

test("AI-3: query_database errors: database_id missing, unknown, not a database, in the trash", async () => {
  assert.equal(await error("query_database", {}), "database_id must be the id of a database from a /p/<id> link; use search to find one.");
  assert.equal(await error("query_database", { database_id: 7 }), "database_id must be the id of a database from a /p/<id> link; use search to find one.");
  for (const id of [MISSING, PROJECTS]) {
    assert.equal(await error("query_database", { database_id: id }), `Database ${id} does not exist; use search to find the database's id.`);
  }
  assert.equal(await error("query_database", { database_id: TRASHED_DB }), `Database ${TRASHED_DB} is in the trash; restore it in mincio to query it.`);
});

test("AI-3: query_database errors: unknown property in a filter or the sort lists the properties", async () => {
  const message = "Unknown property 'Stauts'. Properties: Name, Status, Revenue, Website, Contacts.";
  assert.equal(await error("query_database", { database_id: COMPANIES, filters: [{ property: "Stauts", op: "any_of", value: ["Won"] }] }), message);
  assert.equal(await error("query_database", { database_id: COMPANIES, sort: { property: "Stauts", direction: "asc" } }), message);
});

test("AI-3: query_database errors: unknown op, op that does not fit the type, filter on the title", async () => {
  const bad = (filter: Record<string, unknown>) => error("query_database", { database_id: COMPANIES, filters: [filter] });
  assert.equal(
    await bad({ property: "Status", op: "like", value: "x" }),
    "op must be one of contains, equals, lt, gt, before, after, any_of, relation_contains, is_empty, is_not_empty.",
  );
  assert.equal(
    await bad({ property: "Website", op: "lt", value: 1 }),
    "The filter 'lt' does not fit the text property 'Website'; use contains, is_empty or is_not_empty.",
  );
  assert.equal(
    await bad({ property: "Revenue", op: "contains", value: "1" }),
    "The filter 'contains' does not fit the number property 'Revenue'; use equals, lt, gt, is_empty or is_not_empty.",
  );
  assert.equal(
    await bad({ property: "Name", op: "contains", value: "Acme" }),
    "Name is the title and cannot be filtered; use search with database_id to find rows by title.",
  );
  assert.equal(await bad({ op: "contains", value: "x" }), "Each filter must be {property, op, value}; property is a property name.");
});

test("AI-3: query_database errors: a missing or wrong value for each op, unknown option, row from another database", async () => {
  const bad = (filter: Record<string, unknown>) => error("query_database", { database_id: COMPANIES, filters: [filter] });
  assert.equal(await bad({ property: "Website", op: "contains" }), "The filter 'contains' on 'Website' needs text of 1 to 10000 characters as its value.");
  assert.equal(await bad({ property: "Website", op: "contains", value: "" }), "The filter 'contains' on 'Website' needs text of 1 to 10000 characters as its value.");
  assert.equal(await bad({ property: "Revenue", op: "lt", value: "much" }), "The filter 'lt' on 'Revenue' needs a number as its value.");
  assert.equal(await bad({ property: "Status", op: "any_of", value: "Won" }), "The filter 'any_of' on 'Status' needs a list of 1 to 100 option names as its value.");
  assert.equal(await bad({ property: "Status", op: "any_of", value: [] }), "The filter 'any_of' on 'Status' needs a list of 1 to 100 option names as its value.");
  assert.equal(await bad({ property: "Status", op: "any_of", value: ["Wonn"] }), "Unknown option 'Wonn' of 'Status'. Options: Lead, Won, Lost.");
  assert.equal(await bad({ property: "Contacts", op: "relation_contains", value: 5 }), "The filter 'relation_contains' on 'Contacts' needs the id of a row of People as its value.");
  for (const value of [ACME, MISSING]) {
    assert.equal(await bad({ property: "Contacts", op: "relation_contains", value }), `Row ${value} is not a row of People; use query_database on People to find its id.`);
  }
});

test("AI-3: query_database errors: too many filters, bad sort, sort by a relation, limit out of range, offset negative or past the last row", async () => {
  const filters = Array.from({ length: 21 }, () => ({ property: "Website", op: "is_empty" }));
  const TOO_MANY = "filters must be a list of at most 20 {property, op, value} objects; send fewer filters.";
  assert.equal(await error("query_database", { database_id: COMPANIES, filters }), TOO_MANY);
  assert.equal(await error("query_database", { database_id: COMPANIES, filters: "Won" }), TOO_MANY);
  const SORT = "sort must be {property, direction} with direction asc or desc.";
  assert.equal(await error("query_database", { database_id: COMPANIES, sort: { property: "Revenue", direction: "up" } }), SORT);
  assert.equal(await error("query_database", { database_id: COMPANIES, sort: "Revenue" }), SORT);
  assert.equal(
    await error("query_database", { database_id: COMPANIES, sort: { property: "Contacts", direction: "asc" } }),
    "The relation property 'Contacts' cannot be sorted; sort by Name or a text, number, select or date property.",
  );
  const LIMIT = "limit must be a whole number from 1 to 200; leave it out to get 50 rows.";
  for (const limit of [0, 201, 1.5, "ten"]) assert.equal(await error("query_database", { database_id: COMPANIES, limit }), LIMIT);
  assert.equal(
    await error("query_database", { database_id: COMPANIES, offset: -1 }),
    "offset must be a whole number of 0 or more; leave it out to start at the beginning.",
  );
  assert.equal(await error("query_database", { database_id: COMPANIES, offset: 10 }), "offset 10 is past the last row, which is row 5; use a smaller offset.");
});

// Check 3 (M2): size limits.

test("AI-3: query_database returns up to 50 rows by default (at most 8,000 characters) and at most 200 with a limit, each cell at most 200 characters", async () => {
  const t = await running("rows@example.org");
  try {
    const userId = (t.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
    const m = (mutation: Parameters<typeof applyMutation>[1]) => applyMutation(t.db, mutation, userId);
    m({ type: "database.create", id: ID(500), parentId: null, title: "Big" });
    m({ type: "property.create", id: ID(501), databaseId: ID(500), name: "Notes", propertyType: "text" });
    for (let i = 0; i < 250; i++) {
      m({ type: "row.create", id: ID(1000 + i), databaseId: ID(500), title: `Row ${i}` });
      m({ type: "cell.set", rowId: ID(1000 + i), propertyId: ID(501), value: `${"long text ".repeat(100)}${i}` });
    }
    const { key } = await createKey(t);
    const c = new Client({ name: "mincio-test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(t.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    try {
      const run = async (args: Record<string, unknown>) =>
        ((await c.callTool({ name: "query_database", arguments: { database_id: ID(500), ...args } })) as { content: { text: string }[] }).content[0]!.text;
      for (const [limit, expected] of [[undefined, 0], [50, 50], [200, 200]] as const) {
        const text = await run(limit ? { limit } : {});
        const lines = text.split("\n").filter((l) => l.startsWith("| 01900000"));
        // Without a limit: up to 50 rows, as many as fit in 8,000 characters (NF-5).
        if (limit === undefined) {
          assert.ok(lines.length >= 1 && lines.length <= 50 && text.length <= 8000, `${lines.length} rows, ${text.length} characters`);
          assert.ok(text.endsWith(`Rows 1–${lines.length} of 250.`));
        } else assert.equal(lines.length, expected);
        for (const line of lines) {
          const cell = line.split(" | ")[2]!.replace(/ \|$/, "");
          assert.ok(cell.length <= 200 && cell.endsWith("…"), `cell has ${cell.length} characters`);
        }
        if (limit !== undefined) assert.ok(text.endsWith(`Rows 1–${expected} of 250.`));
      }
      // read_page shows the long value whole and is cut at max_chars like any page.
      const row = (await c.callTool({ name: "read_page", arguments: { id: ID(1000), max_chars: 500 } })) as { content: { text: string }[] };
      assert.ok(row.content[0]!.text.length <= 500);
      assert.match(row.content[0]!.text, /\(Cut off here; call read_page with offset \d+ to read on\.\)$/);
    } finally {
      await c.close();
    }
  } finally {
    await t.close();
  }
});
