import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import type { ChangeEvent } from "../src/server/events.ts";
import type { RowResponse, RowsResponse } from "../src/shared/databases.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, running, type Running } from "./helpers.ts";

/** The ids in the `- [Title](/p/<id>)` lines of an answer, in order. */
const listedIds = (text: string) => [...text.matchAll(/^- \[.*\]\(\/p\/([0-9a-f-]{36})\)/gm)].map((m) => m[1]!);

/** A running server and an MCP client with a write key named "Helper". */
async function writer() {
  const s = await running();
  const { key } = await createKey(s, "Helper", { write: true });
  const mcp = await mcpClient(s, { bearer: key });
  const done = async () => {
    await mcp.close();
    for (const document of s.collab.hocuspocus.documents.values()) document.destroy();
    await s.close();
  };
  return { s, mcp, key, done };
}

const rows = async (s: Running, id: string) => (await (await s.get(`/api/databases/${id}/rows`)).json()) as RowsResponse;
const row = async (s: Running, id: string) => (await (await s.get(`/api/rows/${id}`)).json()) as RowResponse;

/** Everything a call could change, to show that a refused one changed nothing. */
const stored = (s: Running) => ({
  pages: s.db.prepare("select id, title, parent_id, ai_edited_by from pages order by id").all(),
  properties: s.db.prepare("select * from properties order by id").all(),
  cells: s.db.prepare("select * from cell_values order by row_id, property_id").all(),
  relations: s.db.prepare("select * from relations order by row_id, target_row_id").all(),
});

/** Made in the app: Funders with two rows, and Funding with Note, Amount, Status (select), Deadline and Funder (relation). */
async function seed(s: Running, title = "Funding") {
  const ids = { funders: uuidv7(), funding: uuidv7(), note: uuidv7(), amount: uuidv7(), status: uuidv7(), deadline: uuidv7(), funder: uuidv7(), pair: uuidv7(), x: uuidv7(), y: uuidv7() };
  const send = async (m: Parameters<Running["send"]>[0]) => assert.equal((await s.send(m)).status, 200, JSON.stringify(m));
  await send({ type: "database.create", id: ids.funders, parentId: null, title: "Funders" });
  await send({ type: "database.create", id: ids.funding, parentId: null, title });
  await send({ type: "property.create", id: ids.note, databaseId: ids.funding, name: "Note", propertyType: "text" });
  await send({ type: "property.create", id: ids.amount, databaseId: ids.funding, name: "Amount", propertyType: "number" });
  await send({ type: "property.create", id: ids.status, databaseId: ids.funding, name: "Status", propertyType: "select" });
  await send({ type: "property.create", id: ids.deadline, databaseId: ids.funding, name: "Deadline", propertyType: "date" });
  await send({ type: "relation.create", id: ids.funder, pairId: ids.pair, databaseId: ids.funding, targetDatabaseId: ids.funders, name: "Funder" });
  await send({ type: "row.create", id: ids.x, databaseId: ids.funders, title: "Stiftung A" });
  await send({ type: "row.create", id: ids.y, databaseId: ids.funders, title: "Stiftung B" });
  return ids;
}

const hundred = (funders: string[]) =>
  Array.from({ length: 100 }, (_, i) => ({
    title: `Grant ${i + 1}`,
    cells: { note: `Note ${i + 1}`, Amount: (i + 1) * 100, Status: i === 0 ? "In Review" : "in review", Deadline: "2027-03-01", Funder: [funders[i % 2]] },
    markdown: `## Summary ${i + 1}\n\n- point **one**`,
  }));

async function listTools(s: Running, key: string, mode: VersionNegotiationMode) {
  const client = new Client({ name: "mincio-test", version: "0" }, { versionNegotiation: { mode } });
  try {
    await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    return { version: client.getNegotiatedProtocolVersion(), tools: (await client.listTools()).tools };
  } finally {
    await client.close();
  }
}

for (const [version, mode] of [["2026-07-28", { pin: "2026-07-28" }], ["2025-11-25", "legacy"]] as const) {
  test(`AI-10: a write key lists create_rows on ${version}, and its description steers bulk work to it`, async () => {
    const { s, key, done } = await writer();
    try {
      const listed = await listTools(s, key, mode);
      assert.equal(listed.version, version);
      const tool = listed.tools.find((t) => t.name === "create_rows")!;
      assert.ok(tool, "create_rows is listed");
      assert.equal(tool.annotations?.destructiveHint, false);
      assert.match(tool.description!, /instead of .*create_row/);
      assert.match(tool.description!, /update_row/);
    } finally {
      await done();
    }
  });
}

test("AI-10: a read-only key and a session don't list create_rows, and calling it fails", async () => {
  const s = await running();
  try {
    const ids = await seed(s);
    const { key } = await createKey(s, "Reader");
    const before = stored(s);
    for (const credential of [{ bearer: key }, { cookie: s.cookie }]) {
      const mcp = await mcpClient(s, credential);
      assert.equal((await mcp.tools()).includes("create_rows"), false);
      assert.equal((await mcp.call("create_rows", { database_id: ids.funding, rows: [{ title: "Sneaky" }] })).isError, true);
      await mcp.close();
    }
    assert.deepEqual(stored(s), before);
  } finally {
    await s.close();
  }
});

test("AI-10: create_rows creates 100 rows with all cell types and bodies, in input order, and lists each with its id", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const result = await mcp.call("create_rows", { database_id: ids.funding, rows: hundred([ids.x, ids.y]) });
    assert.equal(result.isError, false, result.text);
    assert.ok(result.text.startsWith(`Created 100 rows in [Funding](/p/${ids.funding}):\n`), result.text.slice(0, 200));
    const found = await rows(s, ids.funding);
    assert.deepEqual(found.rows.map((r) => r.title), Array.from({ length: 100 }, (_, i) => `Grant ${i + 1}`));
    assert.deepEqual(listedIds(result.text), found.rows.map((r) => r.id));
    assert.match(result.text, new RegExp(`^- \\[Grant 100\\]\\(/p/${found.rows[99]!.id}\\)$`, "m"));
    const last = found.rows[99]!;
    assert.equal(last.cells[ids.note], "Note 100");
    assert.equal(last.cells[ids.amount], 10_000);
    assert.equal(last.cells[ids.deadline], "2027-03-01");
    assert.deepEqual(last.links[ids.funder]!.map((l) => l.id), [ids.y]);
    // A new option used by all rows is created once, with the first spelling.
    assert.deepEqual(found.properties.find((p) => p.id === ids.status)!.options!.map((o) => o.name), ["In Review"]);
    assert.deepEqual(new Set(found.rows.map((r) => r.cells[ids.status])), new Set(["In Review"]));
    for (const i of [0, 49, 99]) {
      const read = await mcp.call("read_page", { id: found.rows[i]!.id });
      assert.match(read.text, new RegExp(`## Summary ${i + 1}\n\n- point \\*\\*one\\*\\*`));
    }
    // Every body is saved, and no document stays in memory.
    assert.equal(s.db.prepare("select count(*) from pages where parent_id = ? and doc is not null").pluck().get(ids.funding), 100);
    assert.equal(s.collab.hocuspocus.getDocumentsCount(), 0);
  } finally {
    await done();
  }
});

test("AI-10: rows keep their input order even when all are made within one millisecond", async () => {
  const { s, mcp, done } = await writer();
  try {
    for (let round = 0; round < 5; round++) {
      const ids = await seed(s, `Funding ${round}`);
      const titles = Array.from({ length: 100 }, (_, i) => `Row ${i + 1}`);
      mock.timers.enable({ apis: ["Date"], now: Date.now() });
      let result;
      try {
        result = await mcp.call("create_rows", { database_id: ids.funding, rows: titles.map((title) => ({ title })) });
      } finally {
        mock.timers.reset();
      }
      assert.equal(result.isError, false, result.text);
      assert.deepEqual((await rows(s, ids.funding)).rows.map((r) => r.title), titles);
    }
  } finally {
    await done();
  }
});

test("AI-10: an unknown property in row 37 names that row and creates nothing", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const before = stored(s);
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    const list: Record<string, unknown>[] = hundred([ids.x, ids.y]);
    list[36] = { title: "Stiftung X", cells: { Frist: "2027-01-01" } };
    // A later invalid row is not the one reported.
    list[80] = { title: "Later", cells: { Amount: "a lot" } };
    const result = await mcp.call("create_rows", { database_id: ids.funding, rows: list });
    assert.equal(result.isError, true);
    assert.equal(result.text, "Row 37 ('Stiftung X'): unknown property 'Frist'. Properties: Name, Note, Amount, Status, Deadline, Funder.");
    assert.deepEqual(stored(s), before);
    assert.deepEqual(events, []);
  } finally {
    await done();
  }
});

test("AI-10: every kind of invalid item is named by its number, and nothing is created", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const before = stored(s);
    const cases: [unknown, RegExp][] = [
      [{ title: "Bad", cells: { Amount: "a lot" } }, /^Row 2 \('Bad'\): Amount takes a number.*'a lot'/],
      [{ title: "Bad", cells: { Deadline: "1.3.2027" } }, /^Row 2 \('Bad'\): Deadline takes a date/],
      // A link can only name a row that existed before the call.
      [{ title: "Bad", cells: { Funder: [uuidv7()] } }, /^Row 2 \('Bad'\): .* is not a row of Funders/],
      [{ title: "Bad", cells: { Status: "x".repeat(201) } }, /^Row 2 \('Bad'\): .*200 characters/],
      [{ title: "Bad", cells: "Amount: 1" }, /^Row 2 \('Bad'\): cells must be an object/],
      [{ title: "Bad", markdown: "x".repeat(100_001) }, /^Row 2 \('Bad'\): markdown must be text of 1 to 100000 characters/],
      [{ title: 7 }, /^Row 2: title must be text/],
      [{ cells: {} }, /^Row 2: title must be text/],
      ["Bad", /^Row 2: a row is an object with title/],
      [{ title: "t".repeat(501) }, /^Row 2 \('t{60}…'\): title must be text of at most 500 characters/],
      [{ title: "a\n[b](/p/x)", cells: { Nope: 1 } }, /^Row 2 \('a \\\[b\\\]\(\/p\/x\)'\): unknown property 'Nope'/],
    ];
    for (const [item, expected] of cases) {
      const result = await mcp.call("create_rows", { database_id: ids.funding, rows: [{ title: "Fine" }, item] });
      assert.equal(result.isError, true, JSON.stringify(item).slice(0, 100));
      assert.match(result.text, expected);
      assert.match(result.text, /^[^\n]+\.$/);
    }
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

test("AI-10: Markdown that cannot be converted is refused before any row is made, also by create_row", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const before = stored(s);
    const markdown = `${">".repeat(5000)} x`;
    const many = await mcp.call("create_rows", { database_id: ids.funding, rows: [{ title: "Fine", markdown: "ok" }, { title: "Deep", markdown }] });
    assert.equal(many.isError, true);
    assert.match(many.text, /^Row 2 \('Deep'\): its markdown cannot be converted[^\n]+\.$/);
    const one = await mcp.call("create_row", { database_id: ids.funding, title: "Deep", markdown });
    assert.equal(one.isError, true);
    assert.match(one.text, /^Its markdown cannot be converted[^\n]+\.$/);
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

test("AI-10: a list of 0 or 101 rows, or no list, is refused", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const before = stored(s);
    for (const list of [[], Array.from({ length: 101 }, (_, i) => ({ title: `${i}` })), undefined, "rows"]) {
      const result = await mcp.call("create_rows", { database_id: ids.funding, rows: list });
      assert.equal(result.isError, true);
      assert.match(result.text, /^rows must be a list of 1 to 100 rows[^\n]+\.$/);
    }
    const wrong = await mcp.call("create_rows", { database_id: ids.x, rows: [{ title: "a" }] });
    assert.match(wrong.text, /is not a database/);
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

// The MCP SDK refuses larger requests for every tool, before the tool runs.
test("AI-10: a call over 4 MB is refused and creates nothing", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const before = stored(s);
    const list = Array.from({ length: 45 }, (_, i) => ({ title: `${i}`, markdown: "x".repeat(100_000) }));
    const result = await mcp.call("create_rows", { database_id: ids.funding, rows: list });
    assert.equal(result.isError, true);
    assert.match(result.text, /must not exceed 4194304 bytes/);
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

test("AI-10: one call sends one change event for the database, and one for each database linked through a relation", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    const plain = Array.from({ length: 100 }, (_, i) => ({ title: `${i}`, cells: { Amount: i }, markdown: "body" }));
    assert.equal((await mcp.call("create_rows", { database_id: ids.funding, rows: plain })).isError, false);
    assert.deepEqual(events, [{ type: "database", id: ids.funding }]);

    events.length = 0;
    assert.equal((await mcp.call("create_rows", { database_id: ids.funding, rows: hundred([ids.x, ids.y]) })).isError, false);
    assert.deepEqual(events, [{ type: "database", id: ids.funding }, { type: "database", id: ids.funders }]);
  } finally {
    await done();
  }
});

test("AI-10: every row records the credential's user and the AI marker, the linked rows the marker too", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seed(s);
    assert.equal((await mcp.call("create_rows", { database_id: ids.funding, rows: hundred([ids.x, ids.y]) })).isError, false);
    const made = s.db.prepare("select created_by as createdBy, ai_edited_by as mark from pages where parent_id = ?").all(ids.funding);
    assert.equal(made.length, 100);
    for (const page of made) assert.deepEqual(page, { createdBy: s.userId, mark: "Helper" });
    assert.equal((await row(s, ids.x)).aiEditedBy, "Helper");
  } finally {
    await done();
  }
});

test("AI-10: when a body cannot be written, the answer keeps the rows and says which have no body", async () => {
  const { s, mcp, done } = await writer();
  const { hocuspocus } = s.collab;
  const open = hocuspocus.openDirectConnection.bind(hocuspocus);
  try {
    const ids = await seed(s);
    let calls = 0;
    hocuspocus.openDirectConnection = async (...args: Parameters<typeof open>) => {
      if (++calls === 2) throw new Error("disk full (expected by this test)");
      return open(...args);
    };
    mock.method(console, "error", () => {});
    const result = await mcp.call("create_rows", { database_id: ids.funding, rows: ["a", "b", "c"].map((title) => ({ title, markdown: `body ${title}` })) });
    assert.equal(result.isError, false, result.text);
    assert.match(result.text, /^Created 3 rows in /);
    assert.match(result.text, /The rows exist, but the body of row 2 could not be written; do not create them again/);
    assert.match(result.text, /^- \[b\]\(\/p\/[0-9a-f-]{36}\) \(no body\)$/m);
    const [a, b, c] = listedIds(result.text) as [string, string, string];
    for (const [id, expected] of [[a, /body a/], [c, /body c/]] as const) assert.match((await mcp.call("read_page", { id })).text, expected);
    assert.doesNotMatch((await mcp.call("read_page", { id: b })).text, /body b/);
    assert.equal((await rows(s, ids.funding)).rows.length, 3);
  } finally {
    mock.restoreAll();
    hocuspocus.openDirectConnection = open;
    await done();
  }
});
