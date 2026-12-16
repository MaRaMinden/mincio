import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { plainText } from "../src/server/collab.ts";
import { applyMutation } from "../src/server/pages.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import { createKey, running, type Running } from "./helpers.ts";

// NF-5: an AI tool call takes at most 300 ms and returns at most 8,000 characters unless more is requested.

const LIMIT_MS = 300;
const MAX = 8_000;
const schema = getSchema(elementExtensions);
const ID = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const PAGE = (i: number) => ID(0x100 + i);
const LONG = ID(0x50);
const DB = ID(0x60);
const NOTES = ID(0x61);
const STATUS = ID(0x62);
const REVENUE = ID(0x63);
const ROW = (i: number) => ID(0x10000 + i);
const ROWS = 2_000;
const PAGES = 300;

let s: Running;
let client: Client;
let userId: string;

function body(i: number, paragraphs: number) {
  return Array.from({ length: paragraphs }, (_, p) => `Paragraph ${p + 1} of page ${i} talks about the garden, the budget and one small rule of how the team works.`).join("\n\n");
}

function addPage(id: string, parentId: string | null, title: string, text: string) {
  applyMutation(s.db, { type: "page.create", id, parentId, title }, userId);
  const ydoc = prosemirrorJSONToYDoc(schema, markdownToDoc(text), "default");
  s.db.prepare("update pages set doc = ?, plain_text = ? where id = ?").run(Buffer.from(Y.encodeStateAsUpdate(ydoc)), plainText(ydoc), id);
}

before(async () => {
  s = await running();
  userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  // A realistic workspace: 300 pages (every tenth one long, some nested), one page of about 60,000 characters, one database of 2,000 rows.
  for (let i = 0; i < PAGES; i++) addPage(PAGE(i), i % 5 === 4 ? PAGE(i - 1) : null, `Page ${i} garden notes`, body(i, i % 10 === 0 ? 120 : 6));
  addPage(LONG, null, "Handbook", body(0, 700));
  applyMutation(s.db, { type: "database.create", id: DB, parentId: null, title: "Deals" }, userId);
  applyMutation(s.db, { type: "property.create", id: NOTES, databaseId: DB, name: "Notes", propertyType: "text" }, userId);
  applyMutation(s.db, { type: "property.create", id: STATUS, databaseId: DB, name: "Status", propertyType: "select" }, userId);
  applyMutation(s.db, { type: "property.create", id: REVENUE, databaseId: DB, name: "Revenue", propertyType: "number" }, userId);
  s.db.prepare("update properties set options = ? where id = ?").run(JSON.stringify({ options: ["Lead", "Won", "Lost"] }), STATUS);
  const now = "2026-12-01T10:00:00.000Z";
  const page = s.db.prepare("insert into pages (id, parent_id, kind, title, plain_text, created_by, created_at, updated_at) values (?, ?, 'row', ?, 'garden deal', ?, ?, ?)");
  const cell = s.db.prepare("insert into cell_values (row_id, property_id, text_value, number_value) values (?, ?, ?, ?)");
  s.db.transaction(() => {
    for (let i = 0; i < ROWS; i++) {
      page.run(ROW(i), DB, `Deal ${i}`, userId, new Date(Date.UTC(2026, 11, 1) + i).toISOString(), now);
      cell.run(ROW(i), NOTES, `${"Long note about the deal, its garden and its budget. ".repeat(8)}${i}`, null);
      cell.run(ROW(i), STATUS, ["Lead", "Won", "Lost"][i % 3]!, null);
      cell.run(ROW(i), REVENUE, null, (i * 7919) % 100_000);
    }
  })();
  const { key } = await createKey(s);
  client = new Client({ name: "suction-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
});

after(async () => {
  await client.close();
  await s.close();
});

async function call(name: string, args: Record<string, unknown>) {
  const start = performance.now();
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const ms = performance.now() - start;
  assert.notEqual(result.isError, true, result.content[0]?.text);
  return { text: result.content[0]!.text, ms };
}

/** One warm-up call, then the best of five (the answer is the same every time). */
async function best(name: string, args: Record<string, unknown>) {
  const first = await call(name, args);
  let ms = Infinity;
  for (let n = 0; n < 5; n++) ms = Math.min(ms, (await call(name, args)).ms);
  console.log(`  ${name} ${JSON.stringify(args).slice(0, 80)}: ${ms.toFixed(1)} ms, ${first.text.length} characters`);
  return { text: first.text, ms };
}

async function fast(name: string, args: Record<string, unknown>, maxChars = MAX) {
  const r = await best(name, args);
  assert.ok(r.ms <= LIMIT_MS, `${name} took ${r.ms.toFixed(1)} ms (target ${LIMIT_MS} ms)`);
  assert.ok(r.text.length <= maxChars, `${name} returned ${r.text.length} characters (limit ${maxChars})`);
  return r.text;
}

test("NF-5: search in 300 pages takes at most 300 ms and returns at most 8,000 characters by default", async () => {
  assert.match(await fast("search", { query: "garden" }), /Page|Handbook|Deal/);
  await fast("search", { query: "garden budget" });
  await fast("search", { query: "garden", database_id: DB });
  // An explicit limit is a request for more: only the time is bounded.
  const many = await best("search", { query: "garden budget", limit: 50 });
  assert.ok(many.ms <= LIMIT_MS, `search with limit 50 took ${many.ms.toFixed(1)} ms`);
});

test("NF-5: read_page of a 60,000-character page takes at most 300 ms and returns at most 8,000 characters by default", async () => {
  const text = await fast("read_page", { id: LONG });
  assert.match(text, /Cut off here/);
});

test("NF-5: read_page of a normal page, a row, a database and the top level takes at most 300 ms and at most 8,000 characters", async () => {
  await fast("read_page", { id: PAGE(1) });
  await fast("read_page", { id: ROW(7) });
  await fast("read_page", { id: DB });
  await fast("read_page", {});
});

test("NF-5: query_database with a filter and a sort on 2,000 rows takes at most 300 ms and at most 8,000 characters by default", async () => {
  const text = await fast("query_database", {
    database_id: DB,
    filters: [{ property: "Notes", op: "contains", value: "GARDEN" }, { property: "Status", op: "any_of", value: ["Won"] }],
    sort: { property: "Revenue", direction: "desc" },
  });
  assert.match(text, /Rows 1–\d+ of 667\./);
});

test("NF-5: query_database without a limit stops before 8,000 characters and names where to continue", async () => {
  const text = await fast("query_database", { database_id: DB });
  const shown = Number(/Rows 1–(\d+) of 2000\./.exec(text)?.[1]);
  assert.ok(shown >= 1 && shown < 50, `showed ${shown} rows`);
  const next = await call("query_database", { database_id: DB, offset: shown });
  assert.match(next.text, new RegExp(`Rows ${shown + 1}–`));
});

test("NF-5: more than 8,000 characters only when asked for (max_chars, limit)", async () => {
  const page = await call("read_page", { id: LONG, max_chars: 32_000 });
  assert.ok(page.text.length > MAX && page.text.length <= 32_000, `${page.text.length} characters`);
  const rows = await call("query_database", { database_id: DB, limit: 50 });
  assert.ok(rows.text.length > MAX, `${rows.text.length} characters`);
  assert.match(rows.text, /Rows 1–50 of 2000\./);
});
