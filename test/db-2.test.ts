import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCell } from "../src/shared/databases.ts";
import type { RowResponse, RowsResponse } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { applyMutation } from "../src/server/pages.ts";
import { signedIn as baseSignedIn } from "./helpers.ts";

async function signedIn() {
  const instance = await baseSignedIn("db2@example.org", "Dana");
  const { send, get, userId } = instance;
  const rows = async (d: string) => (await (await get(`/api/databases/${d}/rows`)).json()) as RowsResponse;
  /** A database with `n` rows. */
  async function database(n = 1) {
    const d = uuidv7();
    await send({ type: "database.create", id: d, parentId: null, title: "Contacts" });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = uuidv7();
      ids.push(id);
      await send({ type: "row.create", id, databaseId: d, title: `Row ${i}` });
    }
    return { d, ids };
  }
  async function property(databaseId: string, name: string, type: "text" | "number" | "select") {
    const id = uuidv7();
    const res = await send({ type: "property.create", id, databaseId, name, propertyType: type });
    assert.equal(res.status, 200, `create ${name}`);
    return id;
  }
  const set = (rowId: string, propertyId: string, value: string | null) => send({ type: "cell.set", rowId, propertyId, value });
  return { ...instance, send, get, rows, database, property, set, userId };
}

test("DB-2: a number cell rejects \"abc\" and accepts \"-3.5\" and empty", async () => {
  assert.equal(parseCell("number", "abc").ok, false);
  assert.deepEqual(parseCell("number", "-3.5"), { ok: true, value: -3.5 });
  assert.deepEqual(parseCell("number", ""), { ok: true, value: null });
  const { database, property, set, rows } = await signedIn();
  const { d, ids } = await database();
  const p = await property(d, "Score", "number");
  assert.equal((await set(ids[0]!, p, "abc")).status, 400);
  assert.equal((await set(ids[0]!, p, "-3.5")).status, 200);
  assert.deepEqual((await rows(d)).rows[0]!.cells, { [p]: -3.5 });
  assert.equal((await set(ids[0]!, p, "")).status, 200);
  assert.deepEqual((await rows(d)).rows[0]!.cells, {});
});

test("DB-2: a second property named \"status\" next to \"Status\" is rejected", async () => {
  const { database, property, send } = await signedIn();
  const { d } = await database(0);
  const first = await property(d, "Status", "select");
  assert.equal((await send({ type: "property.create", id: uuidv7(), databaseId: d, name: "status", propertyType: "text" })).status, 400);
  const other = await property(d, "Email", "text");
  assert.equal((await send({ type: "property.rename", id: other, name: "STATUS" })).status, 400);
  assert.equal((await send({ type: "property.rename", id: first, name: "status" })).status, 200, "a property may change its own case");
});

test("DB-2: a database has at most 50 properties besides the title", async () => {
  const { database, property, send } = await signedIn();
  const { d } = await database(0);
  for (let i = 0; i < 50; i++) await property(d, `P${i}`, "text");
  assert.equal((await send({ type: "property.create", id: uuidv7(), databaseId: d, name: "One too many", propertyType: "text" })).status, 400);
});

test("DB-2: a text cell keeps up to 10,000 characters and rejects more", async () => {
  assert.equal(parseCell("text", "x".repeat(10_001)).ok, false);
  const { database, property, set, rows } = await signedIn();
  const { d, ids } = await database();
  const p = await property(d, "Notes", "text");
  assert.equal((await set(ids[0]!, p, "x".repeat(10_001))).status, 400);
  assert.equal((await set(ids[0]!, p, "x".repeat(10_000))).status, 200);
  assert.equal((await rows(d)).rows[0]!.cells[p], "x".repeat(10_000));
});

test("DB-2: typing a new value in a select cell creates the option; an existing option matches ignoring case", async () => {
  const { database, property, set, rows } = await signedIn();
  const { d, ids } = await database(2);
  const p = await property(d, "Status", "select");
  await set(ids[0]!, p, "Lead");
  await set(ids[1]!, p, "lead");
  const r = await rows(d);
  assert.deepEqual(r.rows.map((row) => row.cells[p]), ["Lead", "Lead"]);
  assert.deepEqual(r.properties[0]!.options, [{ name: "Lead", rows: 2 }]);
});

test("DB-2: renaming an option changes every cell that uses it, and sending it again changes nothing", async () => {
  const { database, property, set, send, rows, db } = await signedIn();
  const { d, ids } = await database(3);
  const p = await property(d, "Status", "select");
  await set(ids[0]!, p, "Lead");
  await set(ids[1]!, p, "Lead");
  await set(ids[2]!, p, "Customer");
  const rename: Mutation = { type: "select.renameOption", propertyId: p, from: "Lead", to: "Prospect" };
  assert.equal((await send(rename)).status, 200);
  assert.deepEqual((await rows(d)).rows.map((r) => r.cells[p]), ["Prospect", "Prospect", "Customer"]);
  const before = db.prepare("select * from cell_values order by row_id").all();
  assert.equal((await send(rename)).status, 200);
  assert.deepEqual(db.prepare("select * from cell_values order by row_id").all(), before);
  // Renaming onto another option merges the two, which also keeps a replayed rename working (CO-4).
  assert.equal((await send({ type: "select.renameOption", propertyId: p, from: "Prospect", to: "customer" })).status, 200);
  assert.deepEqual((await rows(d)).rows.map((r) => r.cells[p]), ["Customer", "Customer", "Customer"]);
  assert.deepEqual((await rows(d)).properties[0]!.options, [{ name: "Customer", rows: 3 }]);
  assert.equal((await send({ type: "select.renameOption", propertyId: p, from: "Nothing", to: "Other" })).status, 400, "an unknown option");
});

test("DB-2: deleting an option empties its cells, and the rows endpoint counts the rows that use each option", async () => {
  const { database, property, set, send, rows, get } = await signedIn();
  const { d, ids } = await database(3);
  const p = await property(d, "Status", "select");
  await set(ids[0]!, p, "Lead");
  await set(ids[1]!, p, "Lead");
  await set(ids[2]!, p, "Customer");
  assert.deepEqual((await rows(d)).properties[0]!.options, [{ name: "Lead", rows: 2 }, { name: "Customer", rows: 1 }]);
  await send({ type: "page.delete", id: ids[1]! });
  assert.deepEqual((await rows(d)).properties[0]!.options, [{ name: "Lead", rows: 1 }, { name: "Customer", rows: 1 }], "trashed rows are not counted");
  assert.equal((await send({ type: "select.deleteOption", propertyId: p, name: "Lead" })).status, 200);
  const r = await rows(d);
  assert.deepEqual(r.properties[0]!.options, [{ name: "Customer", rows: 1 }]);
  assert.deepEqual(r.rows.map((row) => row.cells[p]), [undefined, "Customer"]);
  const row = (await (await get(`/api/rows/${ids[0]}`)).json()) as RowResponse;
  assert.deepEqual(row.cells, {});
});

test("DB-2: deleting a property deletes its values; sending property mutations again changes nothing", async () => {
  const { database, property, set, send, rows, db } = await signedIn();
  const { d, ids } = await database(1);
  const p = await property(d, "Email", "text");
  const keep = await property(d, "Notes", "text");
  await set(ids[0]!, p, "a@b.c");
  await set(ids[0]!, keep, "hello");
  const create: Mutation = { type: "property.create", id: p, databaseId: d, name: "Different", propertyType: "number" };
  assert.equal((await send(create)).status, 200);
  assert.deepEqual(db.prepare("select name, type from properties where id = ?").get(p), { name: "Email", type: "text" }, "a repeat changes nothing and the type stays");
  assert.equal((await send({ type: "property.delete", id: p })).status, 200);
  assert.equal((await send({ type: "property.delete", id: p })).status, 200);
  assert.equal(db.prepare("select count(*) from cell_values where property_id = ?").pluck().get(p), 0);
  const r = await rows(d);
  assert.deepEqual(r.properties.map((x) => x.name), ["Notes"]);
  assert.deepEqual(r.rows[0]!.cells, { [keep]: "hello" });
});

test("DB-2: the rows and row endpoints return each row's cells, and property and cell changes emit a change event naming the database", async () => {
  const { database, property, set, get, db, userId } = await signedIn();
  const { d, ids } = await database(1);
  const p = await property(d, "Email", "text");
  await set(ids[0]!, p, "a@b.c");
  const row = (await (await get(`/api/rows/${ids[0]}`)).json()) as RowResponse;
  assert.deepEqual(row.cells, { [p]: "a@b.c" });
  assert.deepEqual(row.properties.map((x) => x.name), ["Email"]);
  const event = [{ type: "database", id: d }];
  const q = uuidv7();
  assert.deepEqual(applyMutation(db, { type: "property.create", id: q, databaseId: d, name: "N", propertyType: "number" }, userId), event);
  assert.deepEqual(applyMutation(db, { type: "cell.set", rowId: ids[0]!, propertyId: q, value: "4" }, userId), event);
  assert.deepEqual(applyMutation(db, { type: "cell.set", rowId: ids[0]!, propertyId: q, value: "4" }, userId), [], "same value: no event");
  assert.deepEqual(applyMutation(db, { type: "property.rename", id: q, name: "M" }, userId), event);
  assert.deepEqual(applyMutation(db, { type: "property.delete", id: q }, userId), event);
});

test("DB-2: cells and properties belong to one database; relation properties cannot be created or set until DB-3", async () => {
  const { database, property, set, send } = await signedIn();
  const a = await database(1);
  const b = await database(1);
  const pa = await property(a.d, "Email", "text");
  assert.equal((await set(b.ids[0]!, pa, "x")).status, 400, "a row cannot take another database's property");
  assert.equal((await set(uuidv7(), pa, "x")).status, 404 , "missing row");
  assert.equal((await send({ type: "property.create", id: uuidv7(), databaseId: a.d, name: "Link", propertyType: "relation" } as unknown as Mutation)).status, 400);
});

test("DB-2: a select option name keeps up to 200 characters and rejects more, so every option can be renamed and deleted", async () => {
  assert.equal(parseCell("select", "x".repeat(201)).ok, false);
  const { database, property, set, send, rows } = await signedIn();
  const { d, ids } = await database();
  const p = await property(d, "Status", "select");
  assert.equal((await set(ids[0]!, p, "x".repeat(201))).status, 400);
  assert.equal((await rows(d)).properties[0]!.options?.length ?? 0, 0, "a refused value creates no option");
  const longest = "x".repeat(200);
  assert.equal((await set(ids[0]!, p, longest)).status, 200);
  assert.equal((await send({ type: "select.renameOption", propertyId: p, from: longest, to: "Lead" })).status, 200);
  assert.equal((await send({ type: "select.deleteOption", propertyId: p, name: "Lead" })).status, 200);
  assert.equal((await rows(d)).rows[0]!.cells[p] ?? null, null);
});
