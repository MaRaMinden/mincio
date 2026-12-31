import assert from "node:assert/strict";
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Filter, parseCell, type RowsResponse, type Sort, type View } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";
import { createKey, mcpClient, ROOT, running, signedIn, tempDir } from "./helpers.ts";

/** The local calendar day `n` days from today, as YYYY-MM-DD. */
function day(n: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

type Send = (m: Mutation) => Response | Promise<Response>;

/** A database "Funding" with a date property "Due" and one row per `[title, value]`, in that order. */
async function funding(send: Send, data: [string, string | null][]) {
  const ok = async (m: Mutation) => {
    const res = await send(m);
    assert.equal(res.status, 200, `${JSON.stringify(m)} ${await res.text()}`);
  };
  const database = uuidv7();
  const due = uuidv7();
  await ok({ type: "database.create", id: database, parentId: null, title: "Funding" });
  await ok({ type: "property.create", id: due, databaseId: database, name: "Due", propertyType: "date" });
  const rows: Record<string, string> = {};
  for (const [title, value] of data) {
    const id = (rows[title] = uuidv7());
    await ok({ type: "row.create", id, databaseId: database, title });
    if (value !== null) await ok({ type: "cell.set", rowId: id, propertyId: due, value });
  }
  return { database, due, rows };
}

test("DB-8: a date cell accepts \"2027-03-01\" and empty, and rejects \"1.3.2027\", \"2027-02-30\" and \"tomorrow\"", async () => {
  assert.deepEqual(parseCell("date", "2027-03-01"), { ok: true, value: "2027-03-01" });
  assert.deepEqual(parseCell("date", "2028-02-29"), { ok: true, value: "2028-02-29" });
  assert.deepEqual(parseCell("date", ""), { ok: true, value: null });
  for (const bad of ["1.3.2027", "2027-02-30", "tomorrow", "today", "2027-3-1", "2027-03-01T10:00", "0000-01-01"]) {
    assert.equal(parseCell("date", bad).ok, false, bad);
  }
  const { send, get } = await signedIn("db8@example.org", "Dana");
  const { due, rows, database } = await funding(send, [["Ann", "2027-03-01"]]);
  const res = await send({ type: "cell.set", rowId: rows.Ann!, propertyId: due, value: "2027-02-30" });
  assert.equal(res.status, 400);
  const body = (await (await get(`/api/databases/${database}/rows`)).json()) as RowsResponse;
  assert.equal(body.rows[0]!.cells[due], "2027-03-01");
  assert.equal(body.properties[0]!.type, "date");
});

test("DB-8: before, after and is with fixed and relative values return exactly the expected rows", async (t) => {
  const { send, get } = await signedIn("db8@example.org", "Dana");
  const { database, due } = await funding(send, [
    ["Long ago", "2020-01-15"], ["Last week", day(-7)], ["Yesterday", day(-1)], ["Today", day(0)],
    ["Tomorrow", day(1)], ["In 30 days", day(30)], ["In 31 days", day(31)], ["Far", "2099-12-31"], ["Empty", null],
  ]);
  // The clock is frozen from here, so the day cannot change while the filters run. (Not while seeding: rows list in creation order.)
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const find = async (...filters: { op: "equals" | "before" | "after" | "is_empty" | "is_not_empty"; value?: string }[]) => {
    const query = JSON.stringify(filters.map((f) => ({ property: due, ...f })));
    const res = await get(`/api/databases/${database}/rows?filters=${encodeURIComponent(query)}`);
    assert.equal(res.status, 200, await res.clone().text());
    return ((await res.json()) as RowsResponse).rows.map((r) => r.title);
  };
  assert.deepEqual(await find({ op: "equals", value: "2020-01-15" }), ["Long ago"]);
  assert.deepEqual(await find({ op: "equals", value: "today" }), ["Today"]);
  assert.deepEqual(await find({ op: "equals", value: "today+30" }), ["In 30 days"]);
  assert.deepEqual(await find({ op: "equals", value: "today-7" }), ["Last week"]);
  assert.deepEqual(await find({ op: "before", value: "2020-01-16" }), ["Long ago"]);
  assert.deepEqual(await find({ op: "after", value: "2099-12-30" }), ["Far"]);
  assert.deepEqual(await find({ op: "before", value: "today" }), ["Long ago", "Last week", "Yesterday"]);
  assert.deepEqual(await find({ op: "after", value: "today+30" }), ["In 31 days", "Far"]);
  assert.deepEqual(await find({ op: "before", value: "today-7" }), ["Long ago"]);
  // "Due in the next 30 days", today included.
  assert.deepEqual(await find({ op: "after", value: "today-1" }, { op: "before", value: "today+31" }), ["Today", "Tomorrow", "In 30 days"]);
  // Neither matches the empty cell.
  assert.ok(!(await find({ op: "before", value: "today+36500" })).includes("Empty"));
  assert.ok(!(await find({ op: "after", value: "today-36500" })).includes("Empty"));
  assert.deepEqual(await find({ op: "is_empty" }), ["Empty"]);
  assert.equal((await find({ op: "is_not_empty" })).length, 8);
});

test("DB-8: \"today\" is the server's local date", async () => {
  const { resolveDate } = await import("../src/shared/databases.ts");
  const before = process.env.TZ;
  try {
    const noonUtc = new Date("2027-03-01T12:00:00Z");
    process.env.TZ = "Pacific/Kiritimati"; // UTC+14: already the next day
    assert.equal(resolveDate("today", noonUtc), "2027-03-02");
    process.env.TZ = "Europe/Berlin";
    assert.equal(resolveDate("today", new Date("2027-03-01T23:30:00Z")), "2027-03-02");
    // Across the change to summer time and the end of a month.
    assert.equal(resolveDate("today+30", noonUtc), "2027-03-31");
    assert.equal(resolveDate("today-1", noonUtc), "2027-02-28");
    assert.equal(resolveDate("2027-05-05", noonUtc), "2027-05-05");
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("DB-8: a filter value that does not fit the property's type is refused", async () => {
  const { send, get } = await signedIn("db8@example.org", "Dana");
  const { database, due } = await funding(send, [["Ann", "2027-03-01"]]);
  const amount = uuidv7();
  assert.equal((await send({ type: "property.create", id: amount, databaseId: database, name: "Amount", propertyType: "number" })).status, 200);
  const bad: { property: string; op: string; value: unknown }[] = [
    { property: due, op: "equals", value: 5 },
    { property: due, op: "equals", value: "1.3.2027" },
    { property: due, op: "before", value: "2027-02-30" },
    { property: due, op: "after", value: "today+999999" },
    { property: due, op: "lt", value: 5 },
    { property: amount, op: "equals", value: "today" },
    { property: amount, op: "before", value: "today" },
  ];
  for (const filter of bad) {
    const res = await get(`/api/databases/${database}/rows?filters=${encodeURIComponent(JSON.stringify([filter]))}`);
    assert.equal(res.status, 400, JSON.stringify(filter));
    const view = await send({ type: "view.create", id: uuidv7(), databaseId: database, name: "Bad", filters: [filter as Filter], sort: null });
    assert.equal(view.status, 400, JSON.stringify(filter));
  }
});

test("DB-8: a saved view keeps a relative value as written", async () => {
  const { send, get } = await signedIn("db8@example.org", "Dana");
  const { database, due } = await funding(send, []);
  const filters: Filter[] = [{ property: due, op: "before", value: "today+30" }];
  const sort: Sort = { property: due, direction: "asc" };
  assert.equal((await send({ type: "view.create", id: uuidv7(), databaseId: database, name: "Soon", filters, sort })).status, 200);
  const views = (await (await get(`/api/databases/${database}/views`)).json()) as View[];
  assert.deepEqual([views[0]!.filters, views[0]!.sort], [filters, sort]);
});

test("DB-8: sorting by a date property orders chronologically both ways, with empty cells last", async () => {
  const { send, get } = await signedIn("db8@example.org", "Dana");
  const { database, due } = await funding(send, [["Empty", null], ["March", "2027-03-01"], ["Old", "1999-12-31"], ["Feb", "2027-02-10"]]);
  const titles = async (direction: "asc" | "desc") => {
    const res = await get(`/api/databases/${database}/rows?sort=${encodeURIComponent(JSON.stringify({ property: due, direction }))}`);
    assert.equal(res.status, 200, await res.clone().text());
    return ((await res.json()) as RowsResponse).rows.map((r) => r.title);
  };
  assert.deepEqual(await titles("asc"), ["Old", "Feb", "March", "Empty"]);
  assert.deepEqual(await titles("desc"), ["March", "Feb", "Old", "Empty"]);
});

test("DB-8: the migration keeps a populated database's properties, cell values, relations and views", () => {
  const real = join(ROOT, "migrations");
  const all = readdirSync(real).sort();
  const dir = tempDir("migrations");
  for (const file of all.filter((f) => f < "0010")) copyFileSync(join(real, file), join(dir, file));
  const db = openDatabase(tempDir("data"));
  try {
    migrate(db, dir);
    db.exec(`insert into pages (id, kind, created_at, updated_at) values ('d', 'database', 'now', 'now');
      insert into pages (id, parent_id, kind, created_at, updated_at) values ('r', 'd', 'row', 'now', 'now'), ('s', 'd', 'row', 'now', 'now');
      insert into properties (id, database_id, name, type, position, options) values
        ('n', 'd', 'Count', 'number', 1, '{}'), ('o', 'd', 'Status', 'select', 2, '{"options":["Lead"]}'),
        ('p', 'd', 'Parent', 'relation', 3, '{"target":"d","pair":"c","primary":true}'), ('c', 'd', 'Children', 'relation', 4, '{"target":"d","pair":"p","primary":false}');
      insert into cell_values (row_id, property_id, number_value) values ('r', 'n', 7);
      insert into cell_values (row_id, property_id, text_value) values ('r', 'o', 'Lead');
      insert into relations (row_id, property_id, target_row_id) values ('r', 'p', 's');
      insert into views (id, database_id, name, filters, sort) values ('v', 'd', 'Leads', '[{"property":"o","op":"any_of","value":["Lead"]}]', '{"property":"n","direction":"asc"}');`);
    const snapshot = () => ["properties", "cell_values", "relations", "views"].map((t) => db.prepare(`select * from ${t}`).all());
    const before = snapshot();
    assert.throws(() => db.prepare("update properties set type = 'date' where id = 'n'").run(), /CHECK/);
    for (const file of all.filter((f) => f.startsWith("0010"))) copyFileSync(join(real, file), join(dir, file));
    migrate(db, dir);
    assert.deepEqual(snapshot(), before);
    db.prepare("insert into properties (id, database_id, name, type, position) values ('t', 'd', 'Due', 'date', 5)").run();
    assert.throws(() => db.prepare("delete from properties where id = 'n'").run(), /FOREIGN KEY/, "cell values still reference the table");
    assert.ok(db.prepare("select 1 from sqlite_master where name = 'properties_database_idx'").get());
  } finally {
    db.close();
  }
});

/** A running server, an MCP client with a write key, and the "Funding" database. */
async function mcpFunding() {
  const s = await running("db8@example.org");
  let seeded: Awaited<ReturnType<typeof funding>>;
  let mcp: Awaited<ReturnType<typeof mcpClient>>;
  try {
    seeded = await funding(s.send, [["Overdue", day(-3)], ["Soon", day(10)], ["Later", day(60)], ["Empty", null]]);
    const { key } = await createKey(s, "Helper", { write: true });
    mcp = await mcpClient(s, { bearer: key });
  } catch (error) {
    await s.close();
    throw error;
  }
  const { database, due, rows } = seeded;
  const done = async () => {
    await mcp.close();
    await s.close();
  };
  return { s, mcp, done, database, due, rows };
}

test("DB-8: query_database takes before, after and equals with fixed and relative dates and shows YYYY-MM-DD", async () => {
  const { mcp, done, database, rows } = await mcpFunding();
  try {
    const query = async (...filters: { op: string; value: string }[]) => {
      const res = await mcp.call("query_database", { database_id: database, filters: filters.map((f) => ({ property: "Due", ...f })) });
      assert.equal(res.isError, false, res.text);
      return res.text;
    };
    const soon = await query({ op: "before", value: "today+30" });
    assert.ok(soon.includes(`| Overdue | ${day(-3)} |`) && soon.includes(`| Soon | ${day(10)} |`), soon);
    assert.ok(soon.includes("Rows 1–2 of 2."), soon);
    assert.ok((await query({ op: "after", value: "today+30" })).includes(`| Later | ${day(60)} |`));
    assert.ok((await query({ op: "equals", value: day(10) })).includes("Row 1 of 1."));
    const wrong = await mcp.call("query_database", { database_id: database, filters: [{ property: "Due", op: "before", value: "next Friday" }] });
    assert.ok(wrong.isError && /YYYY-MM-DD/.test(wrong.text), wrong.text);
    const read = await mcp.call("read_page", { id: rows.Soon });
    assert.ok(read.text.includes(`"Due": "${day(10)}"`), read.text);
    assert.ok((await mcp.call("read_page", { id: database })).text.includes("type: date"));
  } finally {
    await done();
  }
});

test("DB-8: create_row and update_row accept YYYY-MM-DD and reject anything else in one sentence", async () => {
  const { mcp, done, database, rows } = await mcpFunding();
  try {
    const updated = await mcp.call("update_row", { id: rows.Soon, cells: { Due: "next Friday" } });
    assert.ok(updated.isError);
    assert.equal(updated.text, "Due takes a date as YYYY-MM-DD, such as 2027-03-01, not 'next Friday'; send null to empty it.");
    const created = await mcp.call("create_row", { database_id: database, title: "New", cells: { Due: 20270301 } });
    assert.ok(created.isError && /YYYY-MM-DD/.test(created.text), created.text);
    assert.equal((await mcp.call("update_row", { id: rows.Soon, cells: { Due: "2027-03-01" } })).isError, false);
    assert.ok((await mcp.call("read_page", { id: rows.Soon })).text.includes(`"Due": "2027-03-01"`));
    assert.equal((await mcp.call("update_row", { id: rows.Soon, cells: { Due: null } })).isError, false);
  } finally {
    await done();
  }
});
