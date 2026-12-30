import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import type { ChangeEvent } from "../src/server/events.ts";
import type { Property, RowsResponse } from "../src/shared/databases.ts";
import type { TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, running, type Running } from "./helpers.ts";

const SCHEMA_TOOLS = ["add_property", "create_database", "rename_option", "rename_property"];

/** The id in the first `/p/<id>` link of a tool's answer. */
const linkedId = (text: string) => text.match(/\/p\/([0-9a-f-]{36})/)?.[1] ?? assert.fail(`no page link in: ${text}`);

const oneSentence = (result: { isError: boolean; text: string }) => {
  assert.equal(result.isError, true, `expected an error, got: ${result.text}`);
  assert.match(result.text, /^[^\n]+\.$/);
};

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
  /** Calls a tool that has to work and returns its answer. */
  const ok = async (tool: string, args: Record<string, unknown>) => {
    const result = await mcp.call(tool, args);
    assert.equal(result.isError, false, result.text);
    return result.text;
  };
  return { s, mcp, ok, done, key };
}

const send = async (s: Running, m: Parameters<Running["send"]>[0]) => {
  const response = await s.send(m);
  assert.equal(response.status, 200, `${JSON.stringify(m)} ${await response.text()}`);
};

const rows = async (s: Running, id: string) => (await (await s.get(`/api/databases/${id}/rows`)).json()) as RowsResponse;
const properties = async (s: Running, id: string): Promise<Property[]> => (await rows(s, id)).properties;
const names = async (s: Running, id: string) => (await properties(s, id)).map((p) => p.name);
const pages = async (s: Running) => ((await (await s.get("/api/pages")).json()) as { pages: TreePage[] }).pages;
const marker = async (s: Running, id: string) => (await pages(s)).find((p) => p.id === id)?.aiEditedBy ?? null;

/** Everything a schema tool could change, to show that a refused call changed nothing. */
const stored = (s: Running) => ({
  pages: s.db.prepare("select id, title, parent_id, ai_edited_by from pages order by id").all(),
  properties: s.db.prepare("select * from properties order by id").all(),
  cells: s.db.prepare("select * from cell_values order by row_id, property_id").all(),
});

/** A database made in the app: Status (select: Lead on two rows, Won on one), Revenue (number). */
async function seed(s: Running) {
  const ids = { database: uuidv7(), status: uuidv7(), revenue: uuidv7(), a: uuidv7(), b: uuidv7(), c: uuidv7() };
  await send(s, { type: "database.create", id: ids.database, parentId: null, title: "Companies" });
  await send(s, { type: "property.create", id: ids.status, databaseId: ids.database, name: "Status", propertyType: "select" });
  await send(s, { type: "property.create", id: ids.revenue, databaseId: ids.database, name: "Revenue", propertyType: "number" });
  for (const [row, title, status] of [[ids.a, "Acme", "Lead"], [ids.b, "Bolt", "Lead"], [ids.c, "Core", "Won"]] as const) {
    await send(s, { type: "row.create", id: row, databaseId: ids.database, title });
    await send(s, { type: "cell.set", rowId: row, propertyId: ids.status, value: status });
  }
  return ids;
}

const statusOf = async (s: Running, ids: Awaited<ReturnType<typeof seed>>) => {
  const found = await rows(s, ids.database);
  return {
    options: found.properties.find((p) => p.id === ids.status)!.options!.map((o) => o.name),
    cells: found.rows.map((r) => r.cells[ids.status]),
  };
};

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
  test(`AI-7: a write key lists the four schema tools on ${version}, and only rename_option is destructive`, async () => {
    const { s, key, done } = await writer();
    try {
      const listed = await listTools(s, key, mode);
      assert.equal(listed.version, version);
      const schema = listed.tools.filter((t) => SCHEMA_TOOLS.includes(t.name));
      assert.deepEqual(schema.map((t) => t.name).sort(), SCHEMA_TOOLS);
      assert.deepEqual(schema.filter((t) => t.annotations?.destructiveHint).map((t) => t.name), ["rename_option"]);
      assert.match(schema.find((t) => t.name === "rename_option")!.description!, /cannot be undone/);
    } finally {
      await done();
    }
  });
}

test("AI-7: a read-only key and a session don't list the schema tools, and calling them fails with an error", async () => {
  const s = await running();
  try {
    const ids = await seed(s);
    const { key } = await createKey(s, "Reader");
    const before = stored(s);
    const calls: [string, Record<string, unknown>][] = [
      ["create_database", { title: "Sneaky" }],
      ["add_property", { database_id: ids.database, name: "Sneaky", type: "text" }],
      ["rename_property", { database_id: ids.database, name: "Status", new_name: "Sneaky" }],
      ["rename_option", { database_id: ids.database, property: "Status", name: "Lead", new_name: "Sneaky" }],
    ];
    for (const credential of [{ bearer: key }, { cookie: s.cookie }]) {
      const mcp = await mcpClient(s, credential);
      const listed = await mcp.tools();
      assert.deepEqual(listed.filter((t) => SCHEMA_TOOLS.includes(t)), []);
      for (const [tool, args] of calls) assert.equal((await mcp.call(tool, args)).isError, true, tool);
      await mcp.close();
    }
    assert.deepEqual(stored(s), before);
  } finally {
    await s.close();
  }
});

test("AI-7: create_database under a page with every property type creates them; read_page and query_database show them and create_row fills them", async () => {
  const { s, ok, done } = await writer();
  try {
    const parent = linkedId(await ok("create_page", { title: "Fundraising" }));
    const funders = linkedId(await ok("create_database", { title: "Funders" }));
    const funder = linkedId(await ok("create_row", { database_id: funders, title: "Trust" }));
    const answer = await ok("create_database", {
      title: "Funding",
      parent_id: parent,
      properties: [
        { name: "Note", type: "text" },
        { name: "Amount", type: "number" },
        { name: "Stage", type: "select" },
        { name: "Deadline", type: "date" },
        { name: "Funder", type: "relation", target_database_id: funders },
      ],
    });
    const id = linkedId(answer);
    assert.equal(answer, `Created [Funding](/p/${id}) with properties Note, Amount, Stage, Deadline, Funder.`);
    assert.equal((await pages(s)).find((p) => p.id === id)?.parentId, parent);
    assert.deepEqual((await properties(s, id)).map((p) => [p.name, p.type]), [["Note", "text"], ["Amount", "number"], ["Stage", "select"], ["Deadline", "date"], ["Funder", "relation"]]);
    assert.deepEqual(await names(s, funders), ["Funding"]);
    const read = await ok("read_page", { id });
    for (const name of ["Note", "Amount", "Stage", "Deadline", "Funder"]) assert.match(read, new RegExp(name));
    await ok("create_row", { database_id: id, title: "Kita", cells: { Note: "first", Amount: 500, Stage: "Idea", Deadline: "2027-03-01", Funder: [funder] } });
    const table = await ok("query_database", { database_id: id });
    assert.match(table, /\| id \| Name \| Note \| Amount \| Stage \| Deadline \| Funder \|/);
    assert.match(table, /\| Kita \| first \| 500 \| Idea \| 2027-03-01 \| Trust \|/);
  } finally {
    await done();
  }
});

test("AI-7: create_database without properties answers with the link alone", async () => {
  const { ok, done } = await writer();
  try {
    const answer = await ok("create_database", { title: "Empty" });
    assert.equal(answer, `Created [Empty](/p/${linkedId(answer)}).`);
  } finally {
    await done();
  }
});

test("AI-7: create_database whose third property clashes with the first creates nothing and sends no event; fixed, it creates exactly one database", async () => {
  const { s, mcp, ok, done } = await writer();
  try {
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    const before = stored(s);
    const input = { title: "Tasks", properties: [{ name: "Status", type: "select" }, { name: "Note", type: "text" }, { name: "status", type: "text" }] };
    const result = await mcp.call("create_database", input);
    oneSentence(result);
    assert.match(result.text, /property 3/);
    assert.match(result.text, /status/);
    assert.deepEqual(stored(s), before);
    assert.deepEqual(events, []);
    input.properties[2]!.name = "Due";
    await ok("create_database", input);
    assert.equal((await pages(s)).filter((p) => p.title === "Tasks").length, 1);
    assert.equal((stored(s).properties as unknown[]).length, 3);
  } finally {
    await done();
  }
});

test("AI-7: create_database with a relation that cannot be made creates neither the database nor any property", async () => {
  const { s, mcp, ok, done } = await writer();
  try {
    const full = uuidv7();
    await send(s, { type: "database.create", id: full, parentId: null, title: "Full" });
    for (let n = 0; n < 50; n++) await send(s, { type: "property.create", id: uuidv7(), databaseId: full, name: `P${n}`, propertyType: "text" });
    const page = linkedId(await ok("create_page", { title: "Not a database" }));
    const before = stored(s);
    for (const target of [full, page, uuidv7()]) {
      const result = await mcp.call("create_database", {
        title: "Half",
        properties: [{ name: "Note", type: "text" }, { name: "Link", type: "relation", target_database_id: target }],
      });
      oneSentence(result);
      assert.deepEqual(stored(s), before);
    }
  } finally {
    await done();
  }
});

test("AI-7: a relation without a target is refused and points to add_property for a link to the new database itself", async () => {
  const { s, mcp, ok, done } = await writer();
  try {
    const before = stored(s);
    const result = await mcp.call("create_database", { title: "People", properties: [{ name: "Manager", type: "relation" }] });
    oneSentence(result);
    assert.match(result.text, /target_database_id/);
    assert.match(result.text, /add_property/);
    assert.deepEqual(stored(s), before);
    const id = linkedId(await ok("create_database", { title: "People" }));
    const answer = await ok("add_property", { database_id: id, name: "Manager", type: "relation", target_database_id: id });
    assert.equal(answer, `Added "Manager" to [People](/p/${id}), with the counterpart "People" in [People](/p/${id}).`);
    assert.deepEqual(await names(s, id), ["Manager", "People"]);
  } finally {
    await done();
  }
});

test("AI-7: add_property adds a column; a relation also creates its counterpart, with a number on a clash", async () => {
  const { s, ok, done } = await writer();
  try {
    const { database } = await seed(s);
    assert.equal(await ok("add_property", { database_id: database, name: "Due", type: "date" }), `Added "Due" to [Companies](/p/${database}).`);
    const people = linkedId(await ok("create_database", { title: "People", properties: [{ name: "Companies", type: "text" }] }));
    const answer = await ok("add_property", { database_id: database, name: "Contacts", type: "relation", target_database_id: people });
    assert.equal(answer, `Added "Contacts" to [Companies](/p/${database}), with the counterpart "Companies 2" in [People](/p/${people}).`);
    assert.deepEqual(await names(s, database), ["Status", "Revenue", "Due", "Contacts"]);
    assert.deepEqual(await names(s, people), ["Companies", "Companies 2"]);
  } finally {
    await done();
  }
});

test("AI-7: rename_property matches the current name ignoring case and can change only the case", async () => {
  const { s, ok, done } = await writer();
  try {
    const { database } = await seed(s);
    assert.equal(await ok("rename_property", { database_id: database, name: "STATUS", new_name: "Stage" }), `Renamed "Status" to "Stage" in [Companies](/p/${database}).`);
    assert.equal(await ok("rename_property", { database_id: database, name: "stage", new_name: "stage" }), `Renamed "Stage" to "stage" in [Companies](/p/${database}).`);
    assert.deepEqual(await names(s, database), ["stage", "Revenue"]);
  } finally {
    await done();
  }
});

test("AI-7: rename_option changes every row that had the option and says how many", async () => {
  const { s, ok, done } = await writer();
  try {
    const ids = await seed(s);
    const answer = await ok("rename_option", { database_id: ids.database, property: "status", name: "Lead", new_name: "Prospect" });
    assert.equal(answer, `Renamed option "Lead" to "Prospect" in "Status"; 2 rows changed.`);
    assert.deepEqual(await statusOf(s, ids), { options: ["Prospect", "Won"], cells: ["Prospect", "Prospect", "Won"] });
    assert.equal(await ok("rename_option", { database_id: ids.database, property: "Status", name: "won", new_name: "Signed" }), `Renamed option "Won" to "Signed" in "Status"; 1 row changed.`);
  } finally {
    await done();
  }
});

test("AI-7: rename_option onto another option merges the two and says so; changing only the case is a rename", async () => {
  const { s, ok, done } = await writer();
  try {
    const ids = await seed(s);
    assert.equal(await ok("rename_option", { database_id: ids.database, property: "Status", name: "Lead", new_name: "lead" }), `Renamed option "Lead" to "lead" in "Status"; 2 rows changed.`);
    assert.equal(await ok("rename_option", { database_id: ids.database, property: "Status", name: "lead", new_name: "won" }), `Renamed option "lead" to "Won" in "Status", merging the two; 2 rows changed.`);
    assert.deepEqual(await statusOf(s, ids), { options: ["Won"], cells: ["Won", "Won", "Won"] });
    assert.equal(await ok("rename_option", { database_id: ids.database, property: "Status", name: "Won", new_name: "Won" }), `Renamed option "Won" to "Won" in "Status"; 0 rows changed.`);
  } finally {
    await done();
  }
});

test("AI-7: rename_option on a missing option, a missing property or a property that isn't a select returns one sentence and changes nothing", async () => {
  const { s, mcp, done } = await writer();
  try {
    const { database } = await seed(s);
    const before = stored(s);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ property: "Status", name: "Lost", new_name: "X" }, /Lost.*Options: Lead, Won\./],
      [{ property: "Stauts", name: "Lead", new_name: "X" }, /Stauts.*Status, Revenue\./],
      [{ property: "Revenue", name: "Lead", new_name: "X" }, /Revenue.*select.*Status/],
      [{ property: "Status", name: "Lead", new_name: "  " }, /new_name/],
      [{ property: "Status", name: "Lead", new_name: "x".repeat(201) }, /new_name.*200/],
    ];
    for (const [args, message] of cases) {
      const result = await mcp.call("rename_option", { database_id: database, ...args });
      oneSentence(result);
      assert.match(result.text, message);
    }
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

test("AI-7: a duplicate name, a 51st property, a relation without a target and an unknown property each return one sentence and create nothing", async () => {
  const { s, mcp, ok, done } = await writer();
  try {
    const { database } = await seed(s);
    const full = linkedId(await ok("create_database", { title: "Full", properties: Array.from({ length: 50 }, (_, n) => ({ name: `P${n}`, type: "text" })) }));
    const before = stored(s);
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["add_property", { database_id: database, name: "status", type: "text" }, /status.*already exists/],
      ["rename_property", { database_id: database, name: "Revenue", new_name: "STATUS" }, /STATUS.*already exists/],
      ["add_property", { database_id: full, name: "One more", type: "text" }, /at most 50/],
      ["add_property", { database_id: database, name: "Loop", type: "relation", target_database_id: full }, /at most 50/],
      ["create_database", { title: "Too big", properties: Array.from({ length: 51 }, (_, n) => ({ name: `P${n}`, type: "text" })) }, /at most 50/],
      ["add_property", { database_id: database, name: "Link", type: "relation" }, /target_database_id/],
      ["add_property", { database_id: database, name: "Link", type: "text", target_database_id: full }, /target_database_id/],
      ["add_property", { database_id: database, name: "Link", type: "checkbox" }, /text, number, select, date or relation/],
      ["add_property", { database_id: database, name: "two\nlines", type: "text" }, /one line/],
      ["rename_property", { database_id: database, name: "Stauts", new_name: "X" }, /^Unknown property 'Stauts'\. Properties: Status, Revenue\.$/],
    ];
    for (const [tool, args, message] of cases) {
      const result = await mcp.call(tool, args);
      assert.equal(result.isError, true, `${tool} ${JSON.stringify(args)}: ${result.text}`);
      assert.match(result.text, /^[^\n]+\.$/);
      assert.match(result.text, message);
    }
    assert.deepEqual(stored(s), before);
  } finally {
    await done();
  }
});

test("AI-7: no schema tool makes a column called Name, which create_row and update_row read as the title", async () => {
  const { s, mcp, ok, done } = await writer();
  try {
    const { database } = await seed(s);
    const other = linkedId(await ok("create_database", { title: "name" }));
    const before = stored(s);
    for (const [tool, args] of [
      ["create_database", { title: "X", properties: [{ name: " name ", type: "text" }] }],
      ["add_property", { database_id: database, name: "NAME", type: "text" }],
      ["rename_property", { database_id: database, name: "Revenue", new_name: "Name" }],
      ["rename_property", { database_id: database, name: "Name", new_name: "Company" }],
      // The counterpart is named after the source database, here "name".
      ["add_property", { database_id: other, name: "Company", type: "relation", target_database_id: database }],
    ] as const) {
      const result = await mcp.call(tool, args);
      assert.equal(result.isError, true, `${tool} ${JSON.stringify(args)}: ${result.text}`);
      assert.match(result.text, /title/);
      assert.match(result.text, /^[^\n]+\.$/);
    }
    assert.deepEqual(stored(s), before);
    // A person can make such a column in the app (DB-2); an AI can rename it out of the way.
    await send(s, { type: "property.create", id: uuidv7(), databaseId: database, name: "Name", propertyType: "text" });
    await ok("rename_property", { database_id: database, name: "name", new_name: "Short name" });
    assert.deepEqual(await names(s, database), ["Status", "Revenue", "Short name"]);
  } finally {
    await done();
  }
});

test("AI-7: an error lists at most 30 names, and names are text in the answers", async () => {
  const { mcp, ok, done } = await writer();
  try {
    const id = linkedId(await ok("create_database", { title: "Wide", properties: Array.from({ length: 40 }, (_, n) => ({ name: `Column ${n}`, type: "text" })) }));
    const result = await mcp.call("rename_property", { database_id: id, name: "Nope", new_name: "X" });
    oneSentence({ ...result, text: result.text });
    assert.match(result.text, /Column 29 and 10 more\.$/);
    assert.doesNotMatch(result.text, /Column 30/);
    const answer = await ok("rename_property", { database_id: id, name: "Column 0", new_name: "[here](https://example.org)" });
    assert.match(answer, /"\\\[here\\\]\(https:\/\/example\.org\)"/);
  } finally {
    await done();
  }
});

test("AI-7: a schema change by an AI records the credential's user, sends the same change events as the app and marks the database", async () => {
  const { s, ok, done } = await writer();
  try {
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    const taken = () => events.splice(0).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const id = linkedId(await ok("create_database", { title: "Made", properties: [{ name: "Stage", type: "select" }] }));
    assert.deepEqual(taken(), [{ type: "database", id }, { type: "tree" }]);
    assert.equal((s.db.prepare("select created_by from pages where id = ?").pluck().get(id)), s.userId);
    assert.equal(await marker(s, id), "Helper");

    const ids = await seed(s);
    taken();
    assert.equal(await marker(s, ids.database), null);
    // The tree is what shows a database's marker, so it is reloaded when the marker changes, and only then.
    await ok("add_property", { database_id: ids.database, name: "Due", type: "date" });
    assert.deepEqual(taken(), [{ type: "database", id: ids.database }, { type: "tree" }]);
    assert.equal(await marker(s, ids.database), "Helper");
    await ok("add_property", { database_id: ids.database, name: "Note", type: "text" });
    assert.deepEqual(taken(), [{ type: "database", id: ids.database }]);

    for (const [tool, args] of [
      ["rename_property", { database_id: ids.database, name: "Note", new_name: "Notes" }],
      ["rename_option", { database_id: ids.database, property: "Status", name: "Lead", new_name: "Prospect" }],
    ] as const) {
      s.db.prepare("update pages set ai_edited_by = null").run();
      await ok(tool, args);
      assert.equal(await marker(s, ids.database), "Helper", tool);
      assert.ok(taken().some((e) => e.type === "tree"), tool);
    }
    // rename_option still marks the rows whose cells it changed.
    const marked = s.db.prepare("select id from pages where kind = 'row' and ai_edited_by = 'Helper' order by id").pluck().all();
    assert.deepEqual(marked, [ids.a, ids.b].sort());

    // A relation changes two databases (DB-3).
    s.db.prepare("update pages set ai_edited_by = null").run();
    taken();
    await ok("add_property", { database_id: ids.database, name: "Made", type: "relation", target_database_id: id });
    assert.deepEqual(taken(), [{ type: "database", id: ids.database }, { type: "database", id }, { type: "tree" }].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    assert.equal(await marker(s, ids.database), "Helper");
    assert.equal(await marker(s, id), "Helper");
  } finally {
    await done();
  }
});

test("AI-7: a person's schema change clears the marker on the databases it changes", async () => {
  const { s, done } = await writer();
  try {
    const ids = await seed(s);
    const other = uuidv7();
    const [text, relation, pair] = [uuidv7(), uuidv7(), uuidv7()];
    await send(s, { type: "database.create", id: other, parentId: null, title: "People" });
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    const mark = () => {
      s.db.prepare("update pages set ai_edited_by = 'Helper' where kind = 'database'").run();
      events.length = 0;
    };
    const markers = async () => [await marker(s, ids.database), await marker(s, other)];
    const cases: [Parameters<Running["send"]>[0], (string | null)[]][] = [
      [{ type: "property.create", id: text, databaseId: ids.database, name: "Note", propertyType: "text" }, [null, "Helper"]],
      [{ type: "property.rename", id: text, name: "Notes" }, [null, "Helper"]],
      [{ type: "property.delete", id: text }, [null, "Helper"]],
      [{ type: "relation.create", id: relation, pairId: pair, databaseId: ids.database, targetDatabaseId: other, name: "Contacts" }, [null, null]],
      [{ type: "select.renameOption", propertyId: ids.status, from: "Lead", to: "Prospect" }, [null, "Helper"]],
      [{ type: "select.deleteOption", propertyId: ids.status, name: "Prospect" }, [null, "Helper"]],
      // Deleting either side deletes both, so both databases change; the target is read before it is gone.
      [{ type: "property.delete", id: pair }, [null, null]],
    ];
    for (const [mutation, expected] of cases) {
      mark();
      await send(s, mutation);
      assert.deepEqual(await markers(), expected, mutation.type);
      assert.ok(events.some((e) => e.type === "tree"), `${mutation.type} reloads the tree`);
    }
  } finally {
    await done();
  }
});

test("AI-7: column moves, saved views and an option typed into a cell leave a database's marker alone", async () => {
  const { s, ok, done } = await writer();
  try {
    const ids = await seed(s);
    await ok("add_property", { database_id: ids.database, name: "Note", type: "text" });
    const view = uuidv7();
    const events: ChangeEvent[] = [];
    s.events.subscribe((e) => events.push(e));
    await send(s, { type: "property.move", databaseId: ids.database, positions: [{ id: ids.revenue, position: 1 }, { id: ids.status, position: 2 }] });
    await send(s, { type: "view.create", id: view, databaseId: ids.database, name: "All", filters: [], sort: null });
    await send(s, { type: "view.rename", id: view, name: "Every one" });
    await send(s, { type: "view.delete", id: view });
    await send(s, { type: "cell.set", rowId: ids.a, propertyId: ids.status, value: "Typed by a person" });
    assert.equal(await marker(s, ids.database), "Helper");
    assert.ok(!events.some((e) => e.type === "tree"));
    s.db.prepare("update pages set ai_edited_by = null").run();
    await ok("update_row", { id: ids.a, cells: { Status: "Typed by an AI" } });
    assert.equal(await marker(s, ids.database), null);
  } finally {
    await done();
  }
});
