import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mutation, TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { applyMutation } from "../src/server/pages.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function signedIn() {
  const instance = setup();
  const password = await addUser(instance.auth, "db@example.org", "Dana");
  const cookie = sessionCookie(await signIn(instance.app, "db@example.org", password));
  const userId = (instance.db.prepare(`select id from "user" where email = ?`).get("db@example.org") as { id: string }).id;
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const get = (path: string) => instance.app.request(path, { headers: { cookie } });
  return { ...instance, cookie, send, get, userId };
}

type Rows = { database: { id: string; title: string }; properties: unknown[]; rows: { id: string; title: string; cells: Record<string, unknown> }[]; total: number };

test("DB-1: database.create and row.create make a database with a row under it, and sending them again changes nothing", async () => {
  const { send, get, db } = await signedIn();
  const [d, r] = [uuidv7(), uuidv7()];
  assert.equal((await send({ type: "database.create", id: d, parentId: null, title: "Contacts" })).status, 200);
  assert.equal((await send({ type: "row.create", id: r, databaseId: d, title: "Jana" })).status, 200);
  const before = db.prepare("select id, parent_id, kind, title, updated_at from pages order by id").all();
  assert.equal((await send({ type: "database.create", id: d, parentId: null, title: "Other" })).status, 200);
  assert.equal((await send({ type: "row.create", id: r, databaseId: d, title: "Other" })).status, 200);
  assert.deepEqual(db.prepare("select id, parent_id, kind, title, updated_at from pages order by id").all(), before);
  assert.deepEqual(db.prepare("select kind, parent_id from pages where id = ?").get(r), { kind: "row", parent_id: d });
  const rows = (await (await get(`/api/databases/${d}/rows`)).json()) as Rows;
  assert.equal(rows.database.title, "Contacts");
  assert.equal(rows.total, 1);
});

test("DB-1: a row is refused in a page, a row, a missing database or a database in the trash", async () => {
  const { send } = await signedIn();
  const [page, d, r] = [uuidv7(), uuidv7(), uuidv7()];
  await send({ type: "page.create", id: page, parentId: null, title: "Page" });
  await send({ type: "database.create", id: d, parentId: null, title: "DB" });
  await send({ type: "row.create", id: r, databaseId: d, title: "Row" });
  for (const databaseId of [page, r, uuidv7()]) {
    assert.equal((await send({ type: "row.create", id: uuidv7(), databaseId, title: "x" })).status, 400);
  }
  await send({ type: "page.delete", id: d });
  assert.equal((await send({ type: "row.create", id: uuidv7(), databaseId: d, title: "x" })).status, 400);
  // A database cannot be placed under a database or row either.
  assert.equal((await send({ type: "database.create", id: uuidv7(), parentId: d, title: "x" })).status, 400);
});

test("DB-1: the rows endpoint lists a database's rows in creation order with their titles and leaves out trashed rows", async () => {
  const { send, get, db } = await signedIn();
  const d = uuidv7();
  const ids = [uuidv7(), uuidv7(), uuidv7()];
  await send({ type: "database.create", id: d, parentId: null, title: "Contacts" });
  for (const [i, id] of ids.entries()) {
    await send({ type: "row.create", id, databaseId: d, title: ["Zed", "Amy", "Max"][i]! });
    db.prepare("update pages set created_at = ? where id = ?").run(`2026-01-0${i + 1}T00:00:00.000Z`, id);
  }
  await send({ type: "page.rename", id: ids[1]!, title: "Amy B" });
  let rows = (await (await get(`/api/databases/${d}/rows`)).json()) as Rows;
  assert.deepEqual(rows.rows, [
    { id: ids[0], title: "Zed", cells: {}, links: {} },
    { id: ids[1], title: "Amy B", cells: {}, links: {} },
    { id: ids[2], title: "Max", cells: {}, links: {} },
  ]);
  assert.equal(rows.total, 3);
  await send({ type: "page.delete", id: ids[0]! });
  rows = (await (await get(`/api/databases/${d}/rows`)).json()) as Rows;
  assert.deepEqual(rows.rows.map((r) => r.title), ["Amy B", "Max"]);
  assert.equal(rows.total, 2);
  assert.equal((await get(`/api/databases/${uuidv7()}/rows`)).status, 404);
});

test("DB-1: the row endpoint returns the row's title, its database and its empty properties; a trashed row is not found", async () => {
  const { send, get } = await signedIn();
  const [d, r] = [uuidv7(), uuidv7()];
  await send({ type: "database.create", id: d, parentId: null, title: "Contacts" });
  await send({ type: "row.create", id: r, databaseId: d, title: "Jana" });
  const row = await (await get(`/api/rows/${r}`)).json();
  assert.deepEqual(row, { id: r, title: "Jana", database: { id: d, title: "Contacts", parentId: null }, properties: [], cells: {}, links: {} });
  assert.equal((await get(`/api/rows/${d}`)).status, 404, "a database is not a row");
  await send({ type: "page.delete", id: r });
  assert.equal((await get(`/api/rows/${r}`)).status, 404);
});

test("DB-1: databases are in the page tree, rows are not", async () => {
  const { send, get } = await signedIn();
  const [d, r] = [uuidv7(), uuidv7()];
  await send({ type: "database.create", id: d, parentId: null, title: "Contacts" });
  await send({ type: "row.create", id: r, databaseId: d, title: "Jana" });
  const { pages } = (await (await get("/api/pages")).json()) as { pages: TreePage[] };
  assert.deepEqual(pages, [{ id: d, parentId: null, kind: "database", title: "Contacts" }]);
});

test("DB-1: creating or renaming a row emits a change event naming its database", async () => {
  const { db, userId } = await signedIn();
  const [d, r] = [uuidv7(), uuidv7()];
  assert.deepEqual(applyMutation(db, { type: "database.create", id: d, parentId: null, title: "C" }, userId), [{ type: "tree" }]);
  assert.deepEqual(applyMutation(db, { type: "row.create", id: r, databaseId: d, title: "A" }, userId), [{ type: "database", id: d }]);
  assert.deepEqual(applyMutation(db, { type: "page.rename", id: r, title: "B" }, userId), [{ type: "database", id: d }]);
  assert.deepEqual(applyMutation(db, { type: "row.create", id: r, databaseId: d, title: "A" }, userId), [], "a repeat changes nothing");
});

test("DB-1: the migration creates properties, cell_values, relations and views, none cascading from user", async () => {
  const { db } = await signedIn();
  for (const table of ["properties", "cell_values", "relations", "views"]) {
    const sql = db.prepare("select sql from sqlite_master where type = 'table' and name = ?").pluck().get(table) as string | undefined;
    assert.ok(sql, `${table} exists`);
    assert.doesNotMatch(sql, /on delete cascade/i, table);
  }
  const columns = (table: string) => (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(columns("properties"), ["id", "database_id", "name", "type", "position", "options"]);
  assert.deepEqual(columns("cell_values"), ["row_id", "property_id", "text_value", "number_value"]);
  assert.deepEqual(columns("relations"), ["row_id", "property_id", "target_row_id"]);
  assert.deepEqual(columns("views"), ["id", "database_id", "name", "filters", "sort"]);
});

test("DB-1: purging a database removes its rows, properties, cell values, relations and views", async () => {
  const { send, db } = await signedIn();
  const [d, r1, r2, p, rel, v] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  await send({ type: "database.create", id: d, parentId: null, title: "C" });
  await send({ type: "row.create", id: r1, databaseId: d, title: "A" });
  await send({ type: "row.create", id: r2, databaseId: d, title: "B" });
  db.prepare("insert into properties (id, database_id, name, type, position) values (?, ?, 'N', 'text', 1)").run(p, d);
  db.prepare("insert into properties (id, database_id, name, type, position) values (?, ?, 'R', 'relation', 2)").run(rel, d);
  db.prepare("insert into cell_values (row_id, property_id, text_value) values (?, ?, 'x')").run(r1, p);
  db.prepare("insert into relations (row_id, property_id, target_row_id) values (?, ?, ?)").run(r1, rel, r2);
  db.prepare("insert into views (id, database_id, name) values (?, ?, 'V')").run(v, d);
  await send({ type: "page.delete", id: d });
  assert.equal((await send({ type: "page.purge", id: d })).status, 200);
  for (const table of ["pages", "properties", "cell_values", "relations", "views"]) {
    assert.equal(db.prepare(`select count(*) from ${table}`).pluck().get(), 0, table);
  }
});
