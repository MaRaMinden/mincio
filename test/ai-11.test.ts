import assert from "node:assert/strict";
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/server/db.ts";
import type { ChangeEvent } from "../src/server/events.ts";
import { migrate } from "../src/server/migrate.ts";
import { applyMutation, MutationError } from "../src/server/pages.ts";
import { editPage } from "../src/server/write.ts";
import type { RowResponse, RowsResponse } from "../src/shared/databases.ts";
import type { Mutation, TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, oauthToken, ROOT, running, tempDir, type Running } from "./helpers.ts";

/** Everything hidden in these tests holds "zq" in its title, text, column or option name, so one look at a whole answer finds any leak. */
const SECRET = /zq/i;
const UNKNOWN = "01900000-0000-7000-8000-00000000dead";

/** The id in the first `/p/<id>` link of a tool's answer. */
const linkedId = (text: string) => text.match(/\/p\/([0-9a-f-]{36})/)?.[1] ?? assert.fail(`no page link in: ${text}`);

/** A running server, an MCP client with a write key named "Helper", and the ways a person and the AI change data. */
async function start() {
  const s = await running();
  const { key } = await createKey(s, "Helper", { write: true });
  const mcp = await mcpClient(s, { bearer: key });
  const send = async (m: Mutation) => {
    const response = await s.send(m);
    assert.equal(response.status, 200, `${JSON.stringify(m)} ${await response.text()}`);
  };
  const ok = async (tool: string, args: Record<string, unknown> = {}) => {
    const result = await mcp.call(tool, args);
    assert.equal(result.isError, false, result.text);
    return result.text;
  };
  const refused = async (tool: string, args: Record<string, unknown>) => {
    const result = await mcp.call(tool, args);
    assert.equal(result.isError, true, `${tool} ${JSON.stringify(args)} gave: ${result.text}`);
    assert.match(result.text, /^[^\n]+\.$/, "one sentence");
    return result.text;
  };
  const make = {
    page: async (title: string, parentId: string | null = null, body?: string) => {
      const id = uuidv7();
      await send({ type: "page.create", id, parentId, title });
      if (body) await ok("edit_page", { id, markdown: body });
      return id;
    },
    database: async (title: string, parentId: string | null = null) => {
      const id = uuidv7();
      await send({ type: "database.create", id, parentId, title });
      return id;
    },
    row: async (databaseId: string, title: string, cells: Record<string, string> = {}, body?: string) => {
      const id = uuidv7();
      await send({ type: "row.create", id, databaseId, title });
      for (const [propertyId, value] of Object.entries(cells)) await send({ type: "cell.set", rowId: id, propertyId, value });
      if (body) await ok("edit_page", { id, markdown: body });
      return id;
    },
    property: async (databaseId: string, name: string, propertyType: "text" | "number" | "select" | "date" = "text") => {
      const id = uuidv7();
      await send({ type: "property.create", id, databaseId, name, propertyType });
      return id;
    },
    relation: async (databaseId: string, targetDatabaseId: string, name: string) => {
      const [id, pairId] = [uuidv7(), uuidv7()];
      await send({ type: "relation.create", id, pairId, databaseId, targetDatabaseId, name });
      return { id, pairId };
    },
  };
  const link = (propertyId: string, rowId: string, targetRowId: string) => send({ type: "relation.link", propertyId, rowId, targetRowId });
  const hidePage = (id: string, hidden = true) => send({ type: "page.hideFromAi", id, hidden });
  const hideProperty = (id: string, hidden = true) => send({ type: "property.hideFromAi", id, hidden });
  const done = async () => {
    await mcp.close();
    for (const document of s.collab.hocuspocus.documents.values()) document.destroy();
    await s.close();
  };
  return { s, key, mcp, send, ok, refused, make, link, hidePage, hideProperty, done };
}

type Started = Awaited<ReturnType<typeof start>>;

/** Runs `run` with a fresh server and closes it afterwards. */
async function withServer(run: (w: Started) => Promise<void>) {
  const w = await start();
  try {
    await run(w);
  } finally {
    await w.done();
  }
}

/** All content, to show that a refused call changed nothing. */
const stored = (s: Running) =>
  ["pages", "properties", "cell_values", "relations", "views", "page_links", "pages_fts"].map((table) => s.db.prepare(`select * from ${table} order by 1, 2`).all());

/**
 * Team
 *   Notes
 *   Zqpersonnel (hidden)      with the sub-page Zqsalaries, the trashed Zqdraft and the database Zqclients
 *   Companies                 Status, Contacts -> People, Cases -> Zqclients; hidden: Zqphone, Zqstage; rows Acme, Bolt and (hidden) Zqrow
 * People                      Role; rows Ada and (hidden) Zqbob
 * Zqold (hidden and in the trash)
 */
async function seed({ make, link, hidePage, hideProperty, send }: Started) {
  const team = await make.page("Team", null, "The harbour team.");
  const notes = await make.page("Notes", team, "Plain harbour notes.\n\n## Plan\n\nOne line.");
  const companies = await make.database("Companies", team);
  const people = await make.database("People");
  const role = await make.property(people, "Role");
  const status = await make.property(companies, "Status", "select");
  const contacts = await make.relation(companies, people, "Contacts");

  const personnel = await make.page("Zqpersonnel", team, `The zqbody of the harbour, for [Team](/p/${team}) and [Companies](/p/${companies}).`);
  const salaries = await make.page("Zqsalaries", personnel, `The zqsalarybody of the harbour, for [Notes](/p/${notes}).`);
  const clients = await make.database("Zqclients", personnel);
  const clientCase = await make.property(clients, "Zqcase", "select");
  const client = await make.row(clients, "Zqclient", { [clientCase]: "Zqoption" }, `The zqclientbody of the harbour, for [Team](/p/${team}).`);
  const draft = await make.page("Zqdraft", personnel, "A zqdraftbody.");
  await send({ type: "page.delete", id: draft });
  const old = await make.page("Zqold", null, "A zqoldbody.");
  await hidePage(old);
  await send({ type: "page.delete", id: old });

  const cases = await make.relation(companies, clients, "Cases");
  const phone = await make.property(companies, "Zqphone");
  const stage = await make.property(companies, "Zqstage", "select");
  const acme = await make.row(companies, "Acme", { [status]: "Lead", [phone]: "zqphonevalue", [stage]: "Zqstageoption" }, "Acme at the harbour.");
  const bolt = await make.row(companies, "Bolt", { [status]: "Lead", [phone]: "zqothervalue" });
  const hiddenRow = await make.row(companies, "Zqrow", { [status]: "Lead", [phone]: "zqrowvalue" }, `The zqrowbody of the harbour, for [Team](/p/${team}).`);
  const ada = await make.row(people, "Ada", { [role]: "Captain" });
  const bob = await make.row(people, "Zqbob", { [role]: "zqrole" }, `The zqbobbody, for [Ada](/p/${ada}).`);
  await link(contacts.id, acme, ada);
  await link(contacts.id, hiddenRow, ada);
  // Ada's counterpart cell would show Zqrow's title (a documented limit), which has its own test below.
  await hideProperty(contacts.pairId);

  for (const id of [personnel, hiddenRow, bob]) await hidePage(id);
  for (const id of [phone, stage]) await hideProperty(id);
  const hidden = { personnel, salaries, clients, client, draft, old, hiddenRow, bob };
  return { team, notes, companies, people, status, contacts, cases, phone, stage, acme, bolt, ada, ...hidden, hidden: Object.values(hidden) };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

/** No secret word and no hidden id anywhere in an answer. */
function assertClean(text: string, ids: Seeded, what: string) {
  assert.doesNotMatch(text, SECRET, what);
  for (const id of ids.hidden) assert.ok(!text.includes(id), `${what} holds the hidden id ${id}: ${text}`);
}

/** What the read tools say about everything visible, and searches for everything hidden. */
const readCalls = (ids: Seeded): [string, Record<string, unknown>][] => [
  ["read_page", { max_chars: 32_000 }],
  ...[ids.team, ids.notes, ids.companies, ids.people, ids.acme, ids.bolt, ids.ada].map((id): [string, Record<string, unknown>] => ["read_page", { id, max_chars: 32_000 }]),
  ...["zqpersonnel", "zqbody", "zqsalaries", "zqclients", "zqclientbody", "zqdraft", "zqold", "zqrow", "zqrowbody", "zqbob", "zq", "harbour", "team"].map((query): [string, Record<string, unknown>] => ["search", { query, limit: 50 }]),
  ["search", { query: "harbour", database_id: ids.companies }],
  ["search", { query: "zq", database_id: ids.people }],
  ["query_database", { database_id: ids.companies, limit: 200 }],
  ["query_database", { database_id: ids.people, limit: 200 }],
  ["query_database", { database_id: ids.companies, filters: [{ property: "Status", op: "any_of", value: ["Lead"] }], sort: { property: "Name", direction: "desc" } }],
  ["query_database", { database_id: ids.companies, filters: [{ property: "Contacts", op: "relation_contains", value: ids.ada }] }],
  ["query_database", { database_id: ids.companies, filters: [{ property: "Cases", op: "is_empty" }] }],
];

/** Every way to name a page, database or row in a tool's input. All of them fail for an id that does not exist. */
const callsWith = (id: string, ids: Seeded): [string, Record<string, unknown>][] => [
  ["read_page", { id }],
  ["search", { query: "harbour", database_id: id }],
  ["query_database", { database_id: id }],
  ["query_database", { database_id: ids.companies, filters: [{ property: "Contacts", op: "relation_contains", value: id }] }],
  ["query_database", { database_id: ids.companies, filters: [{ property: "Cases", op: "relation_contains", value: id }] }],
  ["create_page", { title: "New", parent_id: id }],
  ["create_page", { title: "New", parent_id: id, markdown: "Text" }],
  ["create_row", { database_id: id, title: "New" }],
  ["create_row", { database_id: ids.companies, title: "New", cells: { Contacts: [id] } }],
  ["create_rows", { database_id: id, rows: [{ title: "New" }] }],
  ["create_rows", { database_id: ids.companies, rows: [{ title: "New" }, { title: "Other", cells: { Contacts: [id] } }] }],
  ["edit_page", { id, markdown: "Text" }],
  ["edit_page", { id, markdown: "Text", mode: "replace" }],
  ["edit_page", { id, markdown: "Text", mode: "replace_text", find: "harbour" }],
  ["edit_page", { id, markdown: "Text", mode: "replace_section", heading: "Nothing" }],
  ["update_row", { id, cells: { Name: "New" } }],
  ["update_row", { id, cells: { Status: "Won" } }],
  ["update_row", { id: ids.acme, cells: { Contacts: [id] } }],
  ["update_row", { id: ids.acme, cells: { Contacts: [ids.ada, id] } }],
  ["update_row", { id: ids.acme, cells: { Cases: [id] } }],
  ["rename_page", { id, title: "New" }],
  ["move_page", { id, parent_id: null }],
  ["move_page", { id, parent_id: ids.notes }],
  ["move_page", { id: ids.notes, parent_id: id }],
  ["move_page", { id: ids.team, parent_id: id }],
  ["move_page", { id: ids.acme, parent_id: id }],
  ["trash_page", { id }],
  ["create_database", { title: "New", parent_id: id }],
  ["create_database", { title: "New", properties: [{ name: "Who", type: "relation", target_database_id: id }] }],
  ["add_property", { database_id: id, name: "New", type: "text" }],
  ["add_property", { database_id: ids.companies, name: "New", type: "relation", target_database_id: id }],
  ["rename_property", { database_id: id, name: "Status", new_name: "New" }],
  ["rename_option", { database_id: id, property: "Status", name: "Lead", new_name: "New" }],
];

test("AI-11: search, read_page and query_database show nothing of hidden pages, databases, rows and columns, to an API key, an app and a session", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const { accessToken } = await oauthToken(w.s);
    for (const credential of [{ bearer: w.key }, { bearer: accessToken }, { cookie: w.s.cookie }]) {
      const mcp = await mcpClient(w.s, credential);
      for (const [tool, args] of readCalls(ids)) {
        const { text } = await mcp.call(tool, args);
        assertClean(text, ids, `${tool} ${JSON.stringify(args)}`);
      }
      await mcp.close();
    }
    // What is visible is still there: the calls above did not pass because they were empty.
    assert.equal(await w.ok("read_page"), `Top-level pages:\n\n- [People](/p/${ids.people}) · database\n- [Team](/p/${ids.team})`);
    const team = await w.ok("read_page", { id: ids.team });
    assert.ok(team.endsWith(`Sub-pages:\n\n- [Companies](/p/${ids.companies}) · database\n- [Notes](/p/${ids.notes})`), team);
    const companies = await w.ok("read_page", { id: ids.companies });
    assert.ok(companies.includes(`properties:\n  "Status":\n    type: select\n    options: ["Lead"]\n  "Contacts":\n    type: relation\n    target: "[People](/p/${ids.people})"\n  "Cases":\n    type: relation\nrows: 2\n---`), companies);
    const acme = await w.ok("read_page", { id: ids.acme });
    assert.ok(acme.includes(`properties:\n  "Status": "Lead"\n  "Contacts":\n    - "[Ada](/p/${ids.ada})"\n  "Cases": []\n---\n\nAcme at the harbour.`), acme);
    assert.equal(
      await w.ok("query_database", { database_id: ids.companies }),
      `| id | Name | Status | Contacts | Cases |\n| --- | --- | --- | --- | --- |\n| ${ids.acme} | Acme | Lead | Ada |  |\n| ${ids.bolt} | Bolt | Lead |  |  |\n\nRows 1–2 of 2.`,
    );
  });
});

test("AI-11: a hidden page, sub-page, database or row, in the trash or not, gives every tool the error of an unknown id and changes nothing", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const before = stored(w.s);
    const unknown = callsWith(UNKNOWN, ids);
    const expected: string[] = [];
    for (const [tool, args] of unknown) {
      const text = await w.refused(tool, args);
      assert.doesNotMatch(text, SECRET, `${tool} ${JSON.stringify(args)}`);
      expected.push(text);
    }
    for (const [name, id] of Object.entries({ personnel: ids.personnel, salaries: ids.salaries, clients: ids.clients, client: ids.client, draft: ids.draft, old: ids.old, hiddenRow: ids.hiddenRow, bob: ids.bob })) {
      for (const [index, [tool, args]] of callsWith(id, ids).entries()) {
        assert.equal((await w.refused(tool, args)).replaceAll(id, UNKNOWN), expected[index], `${name}: ${tool} ${JSON.stringify(args)}`);
      }
    }
    assert.deepEqual(stored(w.s), before);
  });
});

test("AI-11: hidden hits and rows are filtered before the limit: search returns as many visible hits as asked for, and paging counts visible rows only", async () => {
  await withServer(async ({ make, hidePage, ok, refused }) => {
    const database = await make.database("Deals");
    // Hidden ones match better (in the title) and come first.
    for (let i = 0; i < 5; i++) await hidePage(await make.row(database, `Zq walrus walrus ${i}`));
    for (let i = 0; i < 3; i++) await make.row(database, `Deal ${i}`, {}, "Seen by a walrus.");
    for (const args of [{ query: "walrus", limit: 3 }, { query: "walrus", limit: 3, database_id: database }]) {
      const hits = (await ok("search", args)).split("\n");
      assert.deepEqual(hits.map((h) => h.match(/\[(.*?)\]/)![1]), ["Deal 0", "Deal 1", "Deal 2"]);
    }
    const page = await ok("query_database", { database_id: database, limit: 2 });
    assert.match(page, /Deal 0[^]*Deal 1[^]*\n\nRows 1–2 of 3\.$/);
    assert.match(await ok("query_database", { database_id: database, limit: 2, offset: 2 }), /Deal 2[^]*\n\nRow 3 of 3\.$/);
    assert.equal(await refused("query_database", { database_id: database, offset: 3 }), "offset 3 is past the last row, which is row 3; use a smaller offset.");
    assert.match(await ok("read_page", { id: database }), /\nrows: 3\n/);
  });
});

test("AI-11: a database whose rows are all hidden, and one whose columns are all hidden, read as empty", async () => {
  await withServer(async ({ make, hidePage, hideProperty, ok }) => {
    const database = await make.database("Deals");
    await hideProperty(await make.property(database, "Zqonly"));
    await hidePage(await make.row(database, "Zqrow"));
    assert.equal(await ok("query_database", { database_id: database }), "The database has no rows.");
    assert.match(await ok("read_page", { id: database }), /\nproperties: \{\}\nrows: 0\n---$/);
    const row = await make.row(database, "Open");
    assert.match(await ok("read_page", { id: row }), /\nproperties: \{\}\n---$/);
  });
});

test("AI-11: a hidden column answers like an unknown one in filters, sorting, cells and schema changes, and no error lists its name", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const before = stored(w.s);
    const calls = (name: string): [string, Record<string, unknown>][] => [
      ["query_database", { database_id: ids.companies, filters: [{ property: name, op: "is_empty" }] }],
      ["query_database", { database_id: ids.companies, filters: [{ property: name, op: "contains", value: "x" }] }],
      ["query_database", { database_id: ids.companies, sort: { property: name, direction: "asc" } }],
      ["update_row", { id: ids.acme, cells: { [name]: "x" } }],
      ["update_row", { id: ids.acme, cells: { Status: "Won", [name]: null } }],
      ["create_row", { database_id: ids.companies, title: "New", cells: { [name]: "x" } }],
      ["create_rows", { database_id: ids.companies, rows: [{ title: "New", cells: { [name]: "x" } }] }],
      ["rename_property", { database_id: ids.companies, name, new_name: "New" }],
      ["rename_option", { database_id: ids.companies, property: name, name: "Zqstageoption", new_name: "New" }],
    ];
    const expected: string[] = [];
    for (const [tool, args] of calls("Nosuch")) expected.push(await w.refused(tool, args));
    for (const text of expected) assert.match(text, /unknown property 'Nosuch'\. Properties: (Name, )?Status, Contacts, Cases\.$/i);
    for (const name of ["Zqphone", "Zqstage", "zqPHONE"]) {
      for (const [index, [tool, args]] of calls(name).entries()) {
        assert.equal((await w.refused(tool, args)).replaceAll(name, "Nosuch"), expected[index], `${tool} ${JSON.stringify(args)}`);
      }
    }
    // Errors that list select properties or options.
    for (const args of [
      { database_id: ids.companies, property: "Contacts", name: "Lead", new_name: "New" },
      { database_id: ids.companies, property: "Status", name: "Nosuch", new_name: "New" },
    ]) assertClean(await w.refused("rename_option", args), ids, "rename_option");
    assert.deepEqual(stored(w.s), before);
  });
});

test("AI-11: a name that a hidden column has is refused as not available, also for the counterpart of a relation, without saying why", async () => {
  await withServer(async ({ s, make, hideProperty, ok, refused }) => {
    const companies = await make.database("Companies");
    const people = await make.database("People");
    await make.property(companies, "Status", "select");
    await hideProperty(await make.property(companies, "Phone"));
    await hideProperty(await make.property(people, "Companies"));
    const before = stored(s);
    assert.equal(await refused("add_property", { database_id: companies, name: "phone", type: "text" }), "The name “phone” is not available; choose another name.");
    assert.equal(await refused("add_property", { database_id: companies, name: "Phone", type: "relation", target_database_id: people }), "The name “Phone” is not available; choose another name.");
    assert.equal(await refused("rename_property", { database_id: companies, name: "Status", new_name: "PHONE" }), "The name “PHONE” is not available; choose another name.");
    // The counterpart would be called "Companies" in People; "Companies 2" would give the hidden column away.
    assert.equal(
      await refused("add_property", { database_id: companies, name: "Contacts", type: "relation", target_database_id: people }),
      "The counterpart column cannot be named “Companies”, which is not available in the target database; rename this database, or ask a person to add the relation.",
    );
    assert.equal(
      await refused("create_database", { title: "Companies", properties: [{ name: "Note", type: "text" }, { name: "Who", type: "relation", target_database_id: people }] }),
      "Nothing was created, because of property 2: The counterpart column cannot be named “Companies”, which is not available in the target database; rename this database, or ask a person to add the relation.",
    );
    // A clash with a visible column still says so.
    assert.equal(await refused("add_property", { database_id: companies, name: "status", type: "text" }), "A property named “status” already exists; choose another name.");
    assert.deepEqual(stored(s), before);
    // Without a hidden column in the way, the counterpart gets a number as before (DB-3).
    const teams = await make.database("Teams");
    await make.property(teams, "Companies");
    assert.match(await ok("add_property", { database_id: companies, name: "Team", type: "relation", target_database_id: teams }), /with the counterpart "Companies 2"/);
  });
});

test("AI-11: when only hidden columns fill a database up to the limit, the refusal does not count them", async () => {
  await withServer(async ({ s, make, hideProperty, refused }) => {
    const database = await make.database("Wide");
    const other = await make.database("Other");
    const properties: string[] = [];
    for (let i = 1; i <= 50; i++) properties.push(await make.property(database, `P${i}`));
    assert.match(await refused("add_property", { database_id: database, name: "More", type: "text" }), /^A database can have at most 50 properties/);
    await hideProperty(properties[0]!);
    const before = stored(s);
    for (const args of [
      { database_id: database, name: "More", type: "text" },
      { database_id: database, name: "More", type: "relation", target_database_id: other },
      { database_id: other, name: "More", type: "relation", target_database_id: database },
    ]) assert.equal(await refused("add_property", args), "This database cannot take another property; use an existing property, or ask a person to delete one.");
    assert.deepEqual(stored(s), before);
  });
});

test("AI-11: every write tool works on what is visible, and no answer shows anything hidden", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const say = async (tool: string, args: Record<string, unknown>) => {
      const text = await w.ok(tool, args);
      assertClean(text, ids, `${tool} ${JSON.stringify(args)}`);
      return text;
    };
    const page = linkedId(await say("create_page", { title: "New page", parent_id: ids.team, markdown: "Text" }));
    await say("create_row", { database_id: ids.companies, title: "Core", cells: { Status: "Lead", Contacts: [ids.ada] }, markdown: "Text" });
    await say("create_rows", { database_id: ids.companies, rows: [{ title: "Dent", cells: { Status: "Won" } }] });
    await say("edit_page", { id: ids.notes, markdown: "More" });
    await say("edit_page", { id: ids.notes, markdown: "two", mode: "replace_text", find: "One" });
    await say("edit_page", { id: ids.notes, markdown: "Three.", mode: "replace_section", heading: "Plan" });
    await say("update_row", { id: ids.acme, cells: { Status: "Won", Contacts: [] } });
    await say("rename_page", { id: ids.team, title: "Crew" });
    await say("move_page", { id: page, parent_id: ids.notes });
    await say("move_page", { id: ids.team, parent_id: null });
    await say("create_database", { title: "Funders", parent_id: ids.team, properties: [{ name: "Who", type: "relation", target_database_id: ids.people }] });
    await say("add_property", { database_id: ids.companies, name: "Amount", type: "number" });
    await say("rename_property", { database_id: ids.companies, name: "Amount", new_name: "Sum" });
    // Lead is now on Bolt, Core and the hidden row, whose cell changes with the option but is not counted.
    assert.equal(await say("rename_option", { database_id: ids.companies, property: "Status", name: "Lead", new_name: "Prospect" }), 'Renamed option "Lead" to "Prospect" in "Status"; 2 rows changed.');
    assert.equal(w.s.db.prepare("select text_value from cell_values where row_id = ? and property_id = ?").pluck().get(ids.hiddenRow, ids.status), "Prospect");
    await say("trash_page", { id: page });
    // What was hidden is as it was.
    assert.equal(w.s.db.prepare("select text_value from cell_values where row_id = ? and property_id = ?").pluck().get(ids.acme, ids.phone), "zqphonevalue");
    for (const [tool, args] of readCalls(ids)) assertClean((await w.mcp.call(tool, args)).text, ids, `${tool} ${JSON.stringify(args)}`);
  });
});

test("AI-11: trash_page is refused when it would trash a hidden sub-page, sub-database, row or column, without naming it; a single row is fine", async () => {
  await withServer(async (w) => {
    const { make, hidePage, hideProperty, send, refused, ok, s } = w;
    const REFUSAL = "This page holds content you may not change; ask a person to delete it.";
    const withPage = await make.page("A");
    await hidePage(await make.page("Zqdeep", await make.page("Between", withPage)));
    const withDatabase = await make.page("B");
    await hidePage(await make.database("Zqdatabase", withDatabase));
    const withRow = await make.page("C");
    const rowDatabase = await make.database("Rows", withRow);
    await hidePage(await make.row(rowDatabase, "Zqrow"));
    const withColumn = await make.page("D");
    const columnDatabase = await make.database("Columns", withColumn);
    await hideProperty(await make.property(columnDatabase, "Zqcolumn"));
    const single = await make.row(columnDatabase, "Single");
    const before = stored(s);
    for (const id of [withPage, withDatabase, withRow, rowDatabase, withColumn, columnDatabase]) assert.equal(await refused("trash_page", { id }), REFUSAL);
    assert.deepEqual(stored(s), before);

    assert.match(await ok("trash_page", { id: single }), /^Moved \[Single\]/);
    // A hidden sub-page that is already in the trash is not in the set.
    const cleared = await make.page("E");
    const gone = await make.page("Zqgone", cleared);
    await hidePage(gone);
    await send({ type: "page.delete", id: gone });
    assert.match(await ok("trash_page", { id: cleared }), /^Moved \[E\]/);
    // A person deletes such a page as before.
    await send({ type: "page.delete", id: withPage });
  });
});

test("AI-11: move_page is refused when a hidden sub-page, sub-database or row would move along, without naming it; a hidden column does not stop it", async () => {
  await withServer(async (w) => {
    const { make, hidePage, hideProperty, send, refused, ok, s } = w;
    const REFUSAL = "This page holds content you may not change; ask a person to move it.";
    const target = await make.page("Target");
    const withPage = await make.page("A");
    await hidePage(await make.page("Zqdeep", await make.page("Between", withPage)));
    const withDatabase = await make.page("B");
    await hidePage(await make.database("Zqdatabase", withDatabase));
    const withRow = await make.page("C");
    const rowDatabase = await make.database("Rows", withRow);
    await hidePage(await make.row(rowDatabase, "Zqrow"));
    const before = stored(s);
    for (const id of [withPage, withDatabase, withRow, rowDatabase]) assert.equal(await refused("move_page", { id, parent_id: target }), REFUSAL);
    assert.equal(await refused("move_page", { id: rowDatabase, parent_id: null }), REFUSAL);
    // A place that is not one gives the error it always gives, hidden content or not.
    assert.match(await refused("move_page", { id: withPage, parent_id: UNKNOWN }), /does not exist/);
    assert.match(await refused("move_page", { id: withPage, parent_id: withPage }), /under itself/);
    // Where the page is already, nothing moves.
    assert.match(await ok("move_page", { id: withPage, parent_id: null }), /^Moved \[A\]/);
    assert.deepEqual(stored(s), before);

    // A column is hidden by its own mark only and stays so wherever its database is.
    const withColumn = await make.page("D");
    const columnDatabase = await make.database("Columns", withColumn);
    await hideProperty(await make.property(columnDatabase, "Zqcolumn"));
    assert.match(await ok("move_page", { id: withColumn, parent_id: target }), /^Moved \[D\]/);
    assert.match(await ok("move_page", { id: columnDatabase, parent_id: null }), /^Moved \[Columns\]/);
    assert.doesNotMatch(await ok("read_page", { id: columnDatabase }), SECRET);
    // A hidden sub-page that is already in the trash does not count.
    const cleared = await make.page("E");
    const gone = await make.page("Zqgone", cleared);
    await hidePage(gone);
    await send({ type: "page.delete", id: gone });
    assert.match(await ok("move_page", { id: cleared, parent_id: target }), /^Moved \[E\]/);
    // A person moves such a page as before.
    await send({ type: "page.move", id: withPage, parentId: target });
  });
});

test("AI-11: hiding one side of a relation removes only that column; the counterpart shows the links and an AI change to it changes them", async () => {
  await withServer(async ({ s, make, link, hideProperty, ok }) => {
    const [companies, people] = [await make.database("Companies"), await make.database("People")];
    const relation = await make.relation(companies, people, "Zqcontacts");
    const acme = await make.row(companies, "Acme");
    const bolt = await make.row(companies, "Bolt");
    const ada = await make.row(people, "Ada");
    await link(relation.id, acme, ada);
    await hideProperty(relation.id);

    for (const args of [{ id: companies }, { id: acme }]) assert.doesNotMatch(await ok("read_page", args), /Zqcontacts|Ada/);
    assert.doesNotMatch(await ok("query_database", { database_id: companies }), /Zqcontacts|Ada/);
    assert.ok((await ok("read_page", { id: ada })).includes(`"Companies":\n    - "[Acme](/p/${acme})"`));
    assert.match(await ok("read_page", { id: people }), /"Companies":\n    type: relation\n    target: /);
    assert.match(await ok("query_database", { database_id: people }), /\| Ada \| Acme \|/);

    await ok("update_row", { id: ada, cells: { Companies: [bolt] } });
    const rows = (await (await s.get(`/api/databases/${companies}/rows`)).json()) as RowsResponse;
    assert.deepEqual(rows.rows.map((r) => (r.links[relation.id] ?? []).map((l) => l.title)), [[], ["Ada"]]);
  });
});

test("AI-11: a link to a hidden row stays whatever an AI writes to the cell, and an AI cannot add one", async () => {
  await withServer(async ({ s, make, link, hidePage, ok, refused }) => {
    const [companies, people] = [await make.database("Companies"), await make.database("People")];
    const relation = await make.relation(companies, people, "Contacts");
    const acme = await make.row(companies, "Acme");
    const [ada, bob, cleo, dora] = [await make.row(people, "Ada"), await make.row(people, "Bob"), await make.row(people, "Cleo"), await make.row(people, "Dora")];
    await link(relation.id, acme, ada);
    await link(relation.id, acme, bob);
    await hidePage(bob);
    await hidePage(dora);
    const linked = async () => ((await (await s.get(`/api/rows/${acme}`)).json()) as RowResponse).links[relation.id]?.map((l) => l.title) ?? [];

    // The documented limit: a visible relation column shows the titles of hidden linked rows.
    assert.match(await ok("query_database", { database_id: companies }), /\| Acme \| Ada; Bob \|/);
    await ok("update_row", { id: acme, cells: { Contacts: [cleo] } });
    assert.deepEqual(await linked(), ["Bob", "Cleo"]);
    await ok("update_row", { id: acme, cells: { Contacts: null } });
    assert.deepEqual(await linked(), ["Bob"]);
    // The full list as read_page shows it, plus one: naming the link that is there adds nothing hidden.
    await ok("update_row", { id: acme, cells: { Contacts: [bob, ada] } });
    assert.deepEqual(await linked(), ["Ada", "Bob"]);
    const expected = `${dora} is not a row of People; use query_database on People to find its rows.`;
    assert.equal(await refused("update_row", { id: acme, cells: { Contacts: [ada, dora] } }), expected);
    assert.equal(await refused("create_row", { database_id: companies, title: "New", cells: { Contacts: [bob] } }), expected.replace(dora, bob));
    assert.deepEqual(await linked(), ["Ada", "Bob"]);
  });
});

test("AI-11: a relation column to a hidden database shows link titles but not the database, and an AI cannot change its cells", async () => {
  await withServer(async ({ s, make, link, hidePage, ok, refused }) => {
    const companies = await make.database("Companies");
    const parent = await make.page("Zqparent");
    const clients = await make.database("Zqclients", parent);
    const relation = await make.relation(companies, clients, "Cases");
    const acme = await make.row(companies, "Acme");
    const kim = await make.row(clients, "Kim");
    await link(relation.id, acme, kim);
    await hidePage(parent);
    const before = stored(s);

    const schema = await ok("read_page", { id: companies });
    assert.ok(schema.includes('"Cases":\n    type: relation\nrows: 1'), schema);
    assert.match(await ok("read_page", { id: acme }), /"Cases":\n    - "\[Kim\]/);
    assert.match(await ok("query_database", { database_id: companies, filters: [{ property: "Cases", op: "is_not_empty" }] }), /\| Acme \| Kim \|/);
    for (const value of [null, [], [kim], [UNKNOWN], "Kim", 5]) {
      assert.equal(await refused("update_row", { id: acme, cells: { Cases: value } }), "An AI cannot change the cells of Cases; leave it out, or ask a person.");
    }
    assert.equal(await refused("create_row", { database_id: companies, title: "New", cells: { Cases: [] } }), "An AI cannot change the cells of Cases; leave it out, or ask a person.");
    for (const value of [kim, UNKNOWN, "", 5]) {
      const text = await refused("query_database", { database_id: companies, filters: [{ property: "Cases", op: "relation_contains", value }] });
      assert.equal(text, "The filter 'relation_contains' is not available on 'Cases'; use is_empty or is_not_empty.");
    }
    assert.deepEqual(stored(s), before);
  });
});

test("AI-11: GET /api/pages/<id>.md applies the same rules to an API key and is unchanged for a session", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const get = (id: string, headers: Record<string, string>) => fetch(`${w.s.origin}/api/pages/${id}.md`, { headers });
    const withKey = { authorization: `Bearer ${w.key}` };
    const unknown = await get(UNKNOWN, withKey);
    assert.equal(unknown.status, 404);
    const expected = await unknown.text();
    for (const id of ids.hidden) {
      const response = await get(id, withKey);
      assert.equal(response.status, 404);
      assert.equal((await response.text()).replaceAll(id, UNKNOWN), expected);
    }
    for (const id of [ids.team, ids.notes, ids.companies, ids.people, ids.acme, ids.ada]) {
      const text = await (await get(id, withKey)).text();
      assertClean(text, ids, id);
      assert.equal(text, await w.ok("read_page", { id, max_chars: 32_000 }));
    }
    const session = { cookie: w.s.cookie };
    assert.match(await (await get(ids.personnel, session)).text(), /title: "Zqpersonnel"[^]*zqbody[^]*Zqclients[^]*Zqsalaries/);
    assert.match(await (await get(ids.team, session)).text(), /Sub-pages:[^]*Zqpersonnel[^]*Linked from:[^]*Zqrow/);
    assert.match(await (await get(ids.companies, session)).text(), /"Zqphone"[^]*Zqstageoption[^]*rows: 3/);
    assert.match(await (await get(ids.acme, session)).text(), /"Zqphone": "zqphonevalue"/);
  });
});

test("AI-11: a page moved under a hidden page is hidden, one moved out is visible again unless it is marked itself", async () => {
  await withServer(async ({ make, send, hidePage, ok, refused }) => {
    const hidden = await make.page("Zqhidden");
    await hidePage(hidden);
    const page = await make.page("Walrus");
    const database = await make.database("Walrus list", page);
    const row = await make.row(database, "Walrus row");
    const visible = async () => {
      for (const id of [page, database, row]) await ok("read_page", { id });
      assert.equal((await ok("search", { query: "walrus" })).split("\n").length, 3);
    };
    const gone = async () => {
      for (const id of [page, database, row]) assert.equal(await refused("read_page", { id }), `Page ${id} does not exist; use search or read_page without an id to find pages.`);
      assert.equal(await ok("search", { query: "walrus" }), "No results.");
    };
    await visible();
    await send({ type: "page.move", id: page, parentId: hidden });
    await gone();
    await send({ type: "page.move", id: page, parentId: null });
    await visible();
    await hidePage(page);
    await gone();
    await send({ type: "page.move", id: page, parentId: hidden });
    await send({ type: "page.move", id: page, parentId: null });
    await gone();
    await hidePage(page, false);
    await visible();
  });
});

test("AI-11: no AI credential can change the setting", async () => {
  await withServer(async ({ s, make, key, mcp }) => {
    const page = await make.page("Notes");
    const property = await make.property(await make.database("Deals"), "Phone");
    const { accessToken } = await oauthToken(s, { scope: "openid offline_access write" });
    const before = stored(s);
    for (const m of [{ type: "page.hideFromAi", id: page, hidden: true }, { type: "property.hideFromAi", id: property, hidden: true }] satisfies Mutation[]) {
      for (const bearer of [key, accessToken]) {
        const response = await fetch(`${s.origin}/api/mutations`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(m) });
        assert.equal(response.status, 401);
      }
      for (const hidden of [true, false]) assert.throws(() => applyMutation(s.db, { ...m, hidden }, s.userId, "Helper"), (e) => e instanceof MutationError && /Only a person/.test(e.message));
    }
    assert.deepEqual((await mcp.tools()).filter((t) => /hid|ai/i.test(t)), []);
    assert.deepEqual(stored(s), before);
  });
});

test("AI-11: the setting reaches the app's data, sends change events, repeats without effect and is no content change", async () => {
  await withServer(async ({ s, make, ok, hidePage, hideProperty }) => {
    const page = await make.page("Notes");
    const database = await make.database("Deals");
    const property = await make.property(database, "Phone");
    const row = await make.row(database, "Acme");
    // An AI changed all of them last, so a lost marker would show.
    await ok("rename_page", { id: page, title: "Notes 2" });
    await ok("rename_property", { database_id: database, name: "Phone", new_name: "Phone 2" });
    await ok("update_row", { id: row, cells: { "Phone 2": "123" } });
    const content = () => s.db.prepare("select id, updated_at, ai_edited_by from pages order by id").all();
    const before = content();
    assert.ok((before as { ai_edited_by: string | null }[]).every((p) => p.ai_edited_by === "Helper"));
    const flags = async () => {
      const { pages } = (await (await s.get("/api/pages")).json()) as { pages: TreePage[] };
      const open = (await (await s.get(`/api/rows/${row}`)).json()) as RowResponse;
      return [pages.find((p) => p.id === page)!.hiddenFromAi, pages.find((p) => p.id === database)!.hiddenFromAi, open.hiddenFromAi, open.properties[0]!.hiddenFromAi];
    };
    assert.deepEqual(await flags(), [undefined, undefined, undefined, undefined]);

    const events: ChangeEvent[] = [];
    const stop = s.events.subscribe((event) => events.push(event));
    for (const hidden of [true, false]) {
      for (const [change, expected] of [
        [() => hidePage(page, hidden), [{ type: "tree" }]],
        [() => hidePage(database, hidden), [{ type: "tree" }]],
        [() => hidePage(row, hidden), [{ type: "database", id: database }]],
        [() => hideProperty(property, hidden), [{ type: "database", id: database }]],
      ] as [() => Promise<void>, ChangeEvent[]][]) {
        await change();
        for (const event of expected) assert.ok(events.some((e) => JSON.stringify(e) === JSON.stringify(event)), JSON.stringify(events));
        events.length = 0;
        await change();
        assert.deepEqual(events, [], "sent again, it changes nothing");
      }
      assert.deepEqual(await flags(), hidden ? [true, true, true, true] : [undefined, undefined, undefined, undefined]);
    }
    stop();
    assert.deepEqual(content(), before);
    // Like every other change, not for a page in the trash or one that does not exist.
    assert.equal((await s.send({ type: "page.delete", id: page })).status, 200);
    assert.equal((await s.send({ type: "page.hideFromAi", id: page, hidden: true })).status, 400);
    assert.equal((await s.send({ type: "page.hideFromAi", id: uuidv7(), hidden: true })).status, 404);
    assert.equal((await s.send({ type: "property.hideFromAi", id: uuidv7(), hidden: true })).status, 404);
  });
});

test("AI-11: deleting a hidden page permanently keeps its earlier trashed sub-pages hidden when they come back", async () => {
  await withServer(async ({ s, make, send, hidePage, ok }) => {
    const top = await make.page("Zqtop");
    const middle = await make.page("Zqmiddle", top);
    const early = await make.page("Zqearly", middle);
    const below = await make.page("Zqbelow", early);
    await hidePage(top);
    await send({ type: "page.delete", id: early });
    // Hidden through a page above the one that is purged.
    await send({ type: "page.delete", id: middle });
    await send({ type: "page.purge", id: middle });
    await send({ type: "page.restore", id: early });
    assert.equal(await ok("search", { query: "zqearly" }), "No results.");
    assert.equal(await ok("search", { query: "zqbelow" }), "No results.");
    assert.equal(await ok("read_page"), "There are no pages yet.");
    const flagged = () => s.db.prepare("select id from pages where hidden_from_ai = 1 order by id").pluck().all();
    assert.deepEqual(flagged(), [top, early].sort(), "only the page that lost its hidden parent is marked");
    // A person can show it again; a page that was not hidden is not marked by a purge.
    await hidePage(early, false);
    assert.match(await ok("read_page", { id: below }), /Zqbelow/);
    const open = await make.page("Open");
    const child = await make.page("Child", open);
    for (const id of [child, open]) await send({ type: "page.delete", id });
    await send({ type: "page.purge", id: open });
    await send({ type: "page.restore", id: child });
    assert.deepEqual(flagged(), [top]);
  });
});

test("AI-11: a page hidden while an AI edit is on its way is not changed", async () => {
  await withServer(async ({ s, make }) => {
    const id = await make.page("Notes", null, "Before.");
    const w = { db: s.db, hocuspocus: s.collab.hocuspocus, emit: s.events.emit, userId: s.userId, aiName: "Helper" };
    const before = stored(s);
    for (const edit of [{ markdown: "After.", mode: "append" }, { markdown: "After.", mode: "replace_text", find: "Before." }] as const) {
      const editing = editPage(w, { id, ...edit });
      applyMutation(s.db, { type: "page.hideFromAi", id, hidden: true }, s.userId);
      await assert.rejects(editing, { message: `Page ${id} does not exist; use search to find one.` });
      applyMutation(s.db, { type: "page.hideFromAi", id, hidden: false }, s.userId);
    }
    assert.deepEqual(stored(s), before);
  });
});

test("AI-11: after the update from a version without the setting, nothing is hidden", () => {
  const dataDir = tempDir("data");
  const old = tempDir("mig");
  for (const file of readdirSync(join(ROOT, "migrations"))) if (file < "0012") copyFileSync(join(ROOT, "migrations", file), join(old, file));
  const db = openDatabase(dataDir);
  try {
    migrate(db, old);
    db.exec(`insert into pages (id, kind, created_at, updated_at) values ('d', 'database', 'now', 'now');
      insert into properties (id, database_id, name, type, position) values ('p', 'd', 'Phone', 'text', 1);`);
    migrate(db, join(ROOT, "migrations"));
    // The previous version, after a rollback, writes rows without the new columns (REL-1).
    db.exec(`insert into pages (id, kind, created_at, updated_at) values ('e', 'page', 'now', 'now');`);
    assert.deepEqual(db.prepare("select id, hidden_from_ai from pages order by id").raw().all(), [["d", 0], ["e", 0]]);
    assert.deepEqual(db.prepare("select id, hidden_from_ai from properties").raw().all(), [["p", 0]]);
  } finally {
    db.close();
  }
});

test("AI-11: the order of search hits does not tell which words hidden content holds", async () => {
  await withServer(async ({ make, hidePage, ok }) => {
    // Two pages an AI could write to test a guess: the ranking must not weigh a word by how many hidden pages hold it.
    await make.page("Alpha", null, "zqguess zqguess zqother");
    await make.page("Beta", null, "zqguess zqother zqother");
    for (let i = 0; i < 6; i++) await make.page(`Filler ${i}`, null, "Nothing to see.");
    const order = async (query: string) => (await ok("search", { query })).split("\n").map((h) => h.match(/\[(.*?)\]/)![1]);
    const before = [await order("zqguess zqother"), await order("zqgu zqot")];
    await hidePage(await make.page("Personnel", null, "The zqguess of the year."));
    await hidePage(await make.page("Pay", null, "Another zqguess."));
    assert.deepEqual([await order("zqguess zqother"), await order("zqgu zqot")], before);
  });
});

/** What the AI may see is the same in both workspaces of the test below; with `secrets`, everything else is hidden between it. */
async function seedTwin({ make, link, hidePage, hideProperty, send }: Started, secrets: boolean) {
  const ids: Record<string, string> = {};
  // Hiding and trashing come last: the bodies are written by the AI, which cannot write what is hidden.
  const last: (() => Promise<void>)[] = [];
  const add = async (name: string, make: Promise<string>) => {
    ids[name] = await make;
    // Rows are listed in the order of their creation time, in milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 2));
  };
  /** A hidden page, database or row. In the workspace without secrets its name stands for an id that does not exist. */
  const secret = async (name: string, make: () => Promise<string>, mark = true) => {
    if (!secrets) return void (ids[name] = uuidv7());
    await add(name, make());
    if (mark) last.push(() => hidePage(ids[name]!));
  };
  const secretly = async (run: () => Promise<unknown>) => void (secrets && (await run()));

  await secret("zqFirst", () => make.page("Zqfirst", null, "The zqfirst harbour plan."));
  await add("team", make.page("Team", null, "The harbour team has a plan."));
  await secret("zqPay", () => make.page("Zqpay", ids.team, `Zqpay for the [harbour](/p/${ids.team}) plan.`));
  await secret("zqDeep", () => make.page("Zqdeep", ids.zqPay, `Harbour plan, zqdeep, see [Team](/p/${ids.team}).`), false);
  await secret("zqDeeper", () => make.page("Zqdeeper", ids.zqDeep, "Harbour plan, zqdeeper."), false);
  await secret("zqTrashedDeep", () => make.page("Zqtrasheddeep", ids.zqDeep, "Harbour plan, zqtrasheddeep."), false);
  await secretly(async () => last.push(() => send({ type: "page.delete", id: ids.zqTrashedDeep! })));
  await add("notes", make.page("Notes", ids.team, `Harbour notes for [Team](/p/${ids.team}).\n\n## Plan\n\nOne line.`));
  await add("free", make.page("Free", null, "Nothing under this one."));
  await add("gone", make.page("Gone", null, "Harbour plan of old."));
  await send({ type: "page.delete", id: ids.gone! });
  await secret("zqGone", () => make.page("Zqgone", ids.team, "Harbour plan, zqgone."));
  await secretly(async () => last.push(() => send({ type: "page.delete", id: ids.zqGone! })));

  await add("people", make.database("People"));
  await add("deals", make.database("Deals", ids.team));
  await secret("zqClients", () => make.database("Zqclients", ids.team));
  await secret("zqClientsBelow", () => make.database("Zqclientsbelow", ids.zqPay), false);
  await secretly(async () => {
    ids.zqEarly = await make.property(ids.deals!, "Zqearly", "select");
    ids.zqCase = await make.property(ids.zqClients!, "Status", "select");
  });
  const status = await make.property(ids.deals!, "Status", "select");
  const amount = await make.property(ids.deals!, "Amount", "number");
  const due = await make.property(ids.deals!, "Due", "date");
  const contacts = await make.relation(ids.deals!, ids.people!, "Contacts");
  // Relations that lead from hidden content to visible databases: the counterpart sits in the visible one and is hidden there.
  await secretly(async () => hideProperty((await make.relation(ids.zqClients!, ids.people!, "Zqwho")).pairId));
  await secretly(async () => hideProperty(ids.zqEarly!));
  await secretly(async () => hideProperty(await make.property(ids.people!, "Zqphone")));
  await secret("zqClient", () => make.row(ids.zqClients!, "Zqclient", { [ids.zqCase!]: "Zqoption" }, "Harbour plan, zqclient."), false);
  await secret("zqClientBelow", () => make.row(ids.zqClientsBelow!, "Zqclientbelow", {}, "Harbour plan."), false);

  await secret("zqAnn", () => make.row(ids.people!, "Zqann", {}, `Zqann, see [Team](/p/${ids.team}).`));
  await add("ada", make.row(ids.people!, "Ada", {}, "Ada knows the harbour plan."));
  await add("ben", make.row(ids.people!, "Ben"));
  await secret("zqDeal", () => make.row(ids.deals!, "Zqdeal", { [status]: "Lead", [amount]: "7", [due]: "2027-01-02", [ids.zqEarly!]: "Zqstage" }, "Harbour plan, zqdeal."));
  await add("acme", make.row(ids.deals!, "Acme", { [status]: "Lead", [amount]: "5", [due]: "2027-01-01" }, "Acme and the harbour plan."));
  await add("bolt", make.row(ids.deals!, "Bolt", { [status]: "Won", [amount]: "9" }));
  await secret("zqLast", () => make.row(ids.deals!, "Zqlast", { [status]: "Won" }));
  await secretly(async () => last.push(() => send({ type: "page.delete", id: ids.zqLast! })));
  await link(contacts.id, ids.acme!, ids.ada!);
  await secretly(() => send({ type: "cell.set", rowId: ids.acme!, propertyId: ids.zqEarly!, value: "Zqacmestage" }));
  for (const run of last) await run();
  return ids;
}

test("AI-11: every tool gives an AI the answers of a workspace in which the hidden content was never made", async () => {
  await withServer((a) =>
    withServer(async (b) => {
      const [secrets, twin] = [await seedTwin(a, true), await seedTwin(b, false)];
      const names = Object.keys(twin);
      const targets = ["", UNKNOWN, ...names.map((n) => `@${n}`)];
      const words = ["Status", "Zqearly", "Zqphone", "People", "Zqwho", "Name", "Contacts", "Nosuch"];
      const calls: [string, Record<string, unknown>][] = [];
      const add = (tool: string, ...inputs: Record<string, unknown>[]) => inputs.forEach((args) => calls.push([tool, args]));

      const OVER_HIDDEN = ["@team", "@people", "@deals"];

      const reads = (ids: string[]) => {
        add("read_page", {}, { offset: 100_000 });
        for (const id of ids) {
          add("read_page", { id }, { id, offset: 100_000 });
          add("search", { query: "harbour", database_id: id }, { query: "zqdeal", database_id: id });
          add("query_database", { database_id: id }, { database_id: id, limit: 1 }, { database_id: id, offset: 2 });
          add("query_database", { database_id: "@deals", filters: [{ property: "Contacts", op: "relation_contains", value: id }] }, { database_id: "@people", filters: [{ property: "Deals", op: "relation_contains", value: id }] });
        }
        for (const query of ["harbour", "harbour plan", "the harbour plan", "h p", "zq", "z", "zqdeep", "zqdeal", "lead", "team", "zqpay plan", "zqstage"]) add("search", { query, limit: 50 }, { query, limit: 1 }, { query, limit: 3 });
        for (const database_id of ["@deals", "@people"]) for (const property of words) {
          for (const direction of ["asc", "desc"]) add("query_database", { database_id, sort: { property, direction } });
          for (const op of ["is_empty", "is_not_empty"]) add("query_database", { database_id, filters: [{ property, op }] });
          add("query_database", { database_id, filters: [{ property, op: "contains", value: "zq" }] }, { database_id, filters: [{ property, op: "any_of", value: ["Zqstage"] }] }, { database_id, filters: [{ property, op: "any_of", value: ["Lead", "Won"] }] });
        }
        for (const [op, value] of [["gt", 6], ["lt", 8], ["equals", 7]]) add("query_database", { database_id: "@deals", filters: [{ property: "Amount", op, value }] });
        add("query_database", { database_id: "@deals", filters: [{ property: "Due", op: "after", value: "2027-01-01" }] });
      };

      reads(targets);
      for (const id of targets.filter((t) => t !== "@free")) {
        add("create_page", { title: "New", parent_id: id }, { title: "New", parent_id: id, markdown: "The harbour." });
        add("create_row", { database_id: id, title: "New" }, { database_id: id, title: "New", cells: { Status: "Lead" } }, { database_id: "@deals", title: "New", cells: { Contacts: [id] } });
        add("create_rows", { database_id: id, rows: [{ title: "New" }, { title: "Other", cells: { Zqearly: "x" } }] }, { database_id: "@deals", rows: [{ title: "New", cells: { Contacts: ["@ada", id] } }] });
        for (const more of [{ mode: "append" }, { mode: "replace_text", find: "zq" }, { mode: "replace_section", heading: "Plan" }]) add("edit_page", { id, markdown: "The new harbour plan.", ...more });
        add("update_row", { id, cells: {} }, { id, cells: { Name: "Renamed" } }, { id, cells: { Status: "Lost" } }, { id, cells: { Zqearly: "x" } }, { id: "@bolt", cells: { Contacts: [id] } }, { id: "@ben", cells: { Deals: [id] } });
        add("rename_page", { id, title: `Harbour ${targets.indexOf(id)}` });
        // A visible page over hidden content is not moved, which has its own test; to where it is already, or to a place that is refused, it gives the same answer.
        if (!OVER_HIDDEN.includes(id)) add("move_page", { id, parent_id: "@free" });
        if (id !== "@deals") add("move_page", { id, parent_id: null });
        add("move_page", { id: "@notes", parent_id: id }, { id: "@acme", parent_id: id }, { id, parent_id: id });
        if (id !== "@notes") add("move_page", { id: "@team", parent_id: id });
        add("create_database", { title: "New", parent_id: id }, { title: "Made", properties: [{ name: "Who", type: "relation", target_database_id: id }] });
        add("add_property", { database_id: id, name: "Added", type: "text" }, { database_id: "@deals", name: `Link ${targets.indexOf(id)}`, type: "relation", target_database_id: id });
        for (const name of id === "@deals" || id === "@people" ? words : ["Status"]) {
          add("rename_option", { database_id: id, property: name, name: "Lead", new_name: "Lead" }, { database_id: id, property: name, name: "Zqstage", new_name: "Zqstage" });
          add("rename_property", { database_id: id, name, new_name: "Status" });
        }
      }
      add("rename_option", { database_id: "@deals", property: "Status", name: "Lead", new_name: "Prospect" }, { database_id: "@deals", property: "Status", name: "Won", new_name: "Prospect" });
      // A visible page over hidden content is not trashed, which has its own test.
      for (const id of targets) if (!["@team", "@notes", "@people", "@deals"].includes(id)) add("trash_page", { id });
      reads(targets.filter((t) => t.startsWith("@") && !t.startsWith("@zq")));

      const covered = new Set(calls.map(([tool]) => tool));
      assert.deepEqual((await a.mcp.tools()).filter((tool) => !covered.has(tool)), [], "every tool is called");
      /** One answer, with ids by name: those of the seed, then new ones by the call that made them. */
      const answers = (w: Started, ids: Record<string, string>) => {
        const known = new Map(Object.entries(ids).map(([name, id]) => [id, `@${name}`]));
        let made = 0;
        return async ([tool, args]: [string, Record<string, unknown>]) => {
          const json = JSON.stringify(args).replace(/"@(\w+)"/g, (_, name: string) => `"${ids[name]}"`);
          const { isError, text } = await w.mcp.call(tool, JSON.parse(json) as Record<string, unknown>);
          const named = text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => {
            if (id !== UNKNOWN && !known.has(id)) known.set(id, `new${++made}`);
            return known.get(id) ?? id;
          });
          return { isError, text: named.replace(/updated: \S+/, "updated:") };
        };
      };
      const [withSecrets, without] = [answers(a, secrets), answers(b, twin)];
      const differences: string[] = [];
      let succeeded = 0;
      for (const call of calls) {
        const [got, expected] = [await withSecrets(call), await without(call)];
        if (!got.isError) succeeded++;
        if (JSON.stringify(got) !== JSON.stringify(expected)) differences.push(`${JSON.stringify(call)}\n  with hidden content: ${got.text}\n  without: ${expected.text}`);
      }
      assert.ok(succeeded > 200, `the calls work: ${succeeded} of ${calls.length}`);
      assert.deepEqual(differences, []);
    }),
  );
});

test("AI-11: people find and see hidden content in the app as before", async () => {
  await withServer(async (w) => {
    const ids = await seed(w);
    const get = async (path: string) => (await w.s.get(path)).text();
    const found = JSON.parse(await get("/api/search?q=zqbody")) as { text: { id: string }[] };
    assert.deepEqual(found.text.map((h) => h.id), [ids.personnel]);
    assert.match(await get("/api/search?q=zqsal"), /Zqsalaries/);
    assert.match(await get("/api/titles?q=zqrow"), new RegExp(ids.hiddenRow));
    const tree = (JSON.parse(await get("/api/pages")) as { pages: TreePage[] }).pages.map((p) => p.id);
    for (const id of [ids.personnel, ids.salaries, ids.clients]) assert.ok(tree.includes(id));
    assert.match(await get("/api/trash"), /Zqold/);
    assert.match(await get(`/api/pages/${ids.team}/backlinks`), /Zqpersonnel/);
    const companies = JSON.parse(await get(`/api/databases/${ids.companies}/rows`)) as RowsResponse;
    assert.deepEqual([companies.total, companies.rows.map((r) => r.title)], [3, ["Acme", "Bolt", "Zqrow"]]);
    assert.deepEqual(companies.properties.map((p) => p.name), ["Status", "Contacts", "Cases", "Zqphone", "Zqstage"]);
    assert.equal(companies.rows[2]!.cells[ids.phone], "zqrowvalue");
    const filter = encodeURIComponent(JSON.stringify([{ property: ids.phone, op: "contains", value: "zqphone" }]));
    assert.equal((JSON.parse(await get(`/api/databases/${ids.companies}/rows?filters=${filter}`)) as RowsResponse).total, 1);
    const row = JSON.parse(await get(`/api/rows/${ids.hiddenRow}`)) as RowResponse;
    assert.deepEqual([row.cells[ids.phone], row.links[ids.contacts.id]?.map((l) => l.title)], ["zqrowvalue", ["Ada"]]);
    // And they change it as before.
    await w.send({ type: "cell.set", rowId: ids.hiddenRow, propertyId: ids.phone, value: "new" });
    await w.send({ type: "page.rename", id: ids.salaries, title: "Pay" });
  });
});
