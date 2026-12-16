import assert from "node:assert/strict";
import { test } from "node:test";
import type { Filter, RowsResponse } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

/**
 * One seeded database "Contacts" with rows Ann, Bo, Cy, Dee, Eli (and a trashed Fay), and
 * a second one, "Companies", for the relation property. Relations are seeded in SQL, the way
 * DB-3 stores them: once, under the primary property.
 */
async function seeded() {
  const instance = setup();
  const password = await addUser(instance.auth, "db4@example.org", "Dana");
  const cookie = sessionCookie(await signIn(instance.app, "db4@example.org", password));
  const { db, app } = instance;
  const send = async (m: Mutation) => {
    const res = await app.request("/api/mutations", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(m) });
    assert.equal(res.status, 200, JSON.stringify(m));
  };
  const contacts = uuidv7();
  const companies = uuidv7();
  await send({ type: "database.create", id: contacts, parentId: null, title: "Contacts" });
  await send({ type: "database.create", id: companies, parentId: null, title: "Companies" });
  const prop = async (databaseId: string, name: string, propertyType: "text" | "number" | "select") => {
    const id = uuidv7();
    await send({ type: "property.create", id, databaseId, name, propertyType });
    return id;
  };
  const email = await prop(contacts, "Email", "text");
  const score = await prop(contacts, "Score", "number");
  const status = await prop(contacts, "Status", "select");
  const company = uuidv7();
  const contactsOf = uuidv7();
  db.prepare("insert into properties (id, database_id, name, type, position, options) values (?, ?, 'Company', 'relation', 10, ?)").run(
    company, contacts, JSON.stringify({ target: companies, pair: contactsOf, primary: true }),
  );
  db.prepare("insert into properties (id, database_id, name, type, position, options) values (?, ?, 'Contacts', 'relation', 1, ?)").run(
    contactsOf, companies, JSON.stringify({ target: contacts, pair: company, primary: false }),
  );
  const row = async (databaseId: string, title: string, cells: Record<string, string> = {}) => {
    const id = uuidv7();
    await send({ type: "row.create", id, databaseId, title });
    for (const [propertyId, value] of Object.entries(cells)) await send({ type: "cell.set", rowId: id, propertyId, value });
    return id;
  };
  const ann = await row(contacts, "Ann", { [email]: "ann@Stadtbücherei.example", [score]: "10", [status]: "Lead" });
  const bo = await row(contacts, "Bo", { [email]: "bo@repair.example", [score]: "-3.5", [status]: "Customer" });
  const cy = await row(contacts, "Cy", { [score]: "0", [status]: "Contacted" });
  const dee = await row(contacts, "Dee", { [email]: "dee@STADTBÜCHEREI.example", [score]: "20" });
  const eli = await row(contacts, "Eli");
  const fay = await row(contacts, "Fay", { [email]: "fay@stadtbücherei.example", [score]: "10", [status]: "Lead" });
  await send({ type: "page.delete", id: fay });
  const x = await row(companies, "X");
  const y = await row(companies, "Y");
  const trashed = await row(companies, "Z");
  const link = db.prepare("insert into relations (row_id, property_id, target_row_id) values (?, ?, ?)");
  link.run(ann, company, x);
  link.run(bo, company, x);
  link.run(cy, company, y);
  link.run(dee, company, trashed);
  await send({ type: "page.delete", id: trashed });

  const names = ["Ann", "Bo", "Cy", "Dee", "Eli"];
  const ids: Record<string, string> = { Ann: ann, Bo: bo, Cy: cy, Dee: dee, Eli: eli };
  async function find(...filters: Filter[]): Promise<string[]> {
    const res = await app.request(`/api/databases/${contacts}/rows?filters=${encodeURIComponent(JSON.stringify(filters))}`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as RowsResponse;
    assert.equal(body.total, body.rows.length);
    return body.rows.map((r) => r.title);
  }
  const raw = (filters: string) => app.request(`/api/databases/${contacts}/rows?filters=${encodeURIComponent(filters)}`, { headers: { cookie } });
  return { find, raw, names, ids, contacts, companies, p: { email, score, status, company }, x, y, trashed, send, row, cookie, app };
}

test("DB-4: text \"contains\" returns the matching rows, ignoring case, also for ü and Ü", async () => {
  const { find, p } = await seeded();
  assert.deepEqual(await find({ property: p.email, op: "contains", value: "REPAIR" }), ["Bo"]);
  assert.deepEqual(await find({ property: p.email, op: "contains", value: "stadtbücherei" }), ["Ann", "Dee"]);
  assert.deepEqual(await find({ property: p.email, op: "contains", value: "STADTBÜCHEREI" }), ["Ann", "Dee"]);
  // % and _ are plain characters.
  assert.deepEqual(await find({ property: p.email, op: "contains", value: "%" }), []);
});

test("DB-4: number \"equals\", \"less than\" and \"greater than\" return exactly the expected rows and never match empty cells", async () => {
  const { find, p } = await seeded();
  assert.deepEqual(await find({ property: p.score, op: "equals", value: 10 }), ["Ann"]);
  assert.deepEqual(await find({ property: p.score, op: "equals", value: 0 }), ["Cy"]);
  assert.deepEqual(await find({ property: p.score, op: "lt", value: 10 }), ["Bo", "Cy"]);
  assert.deepEqual(await find({ property: p.score, op: "gt", value: 0 }), ["Ann", "Dee"]);
  assert.deepEqual(await find({ property: p.score, op: "lt", value: 1000 }), ["Ann", "Bo", "Cy", "Dee"]); // not Eli, whose score is empty
  assert.deepEqual(await find({ property: p.score, op: "gt", value: -1000 }), ["Ann", "Bo", "Cy", "Dee"]);
});

test("DB-4: select \"is any of\" returns rows with any of the given options", async () => {
  const { find, p } = await seeded();
  assert.deepEqual(await find({ property: p.status, op: "any_of", value: ["Lead"] }), ["Ann"]);
  assert.deepEqual(await find({ property: p.status, op: "any_of", value: ["Lead", "Contacted"] }), ["Ann", "Cy"]);
  assert.deepEqual(await find({ property: p.status, op: "any_of", value: ["Nothing"] }), []);
});

test("DB-4: relation \"contains a given row\" finds links stored on either side and ignores trashed rows", async () => {
  const { find, raw, p, x, y, trashed, companies, ids, app, cookie } = await seeded();
  assert.deepEqual(await find({ property: p.company, op: "relation_contains", value: x }), ["Ann", "Bo"]);
  assert.deepEqual(await find({ property: p.company, op: "relation_contains", value: y }), ["Cy"]);
  assert.deepEqual(await find({ property: p.company, op: "relation_contains", value: trashed }), []);
  // The counterpart column of Companies reads the same links reversed.
  const pair = (await (await app.request(`/api/databases/${companies}/rows`, { headers: { cookie } })).json()) as RowsResponse;
  const contactsOf = pair.properties.find((q) => q.name === "Contacts")!.id;
  const res = await app.request(`/api/databases/${companies}/rows?filters=${encodeURIComponent(JSON.stringify([{ property: contactsOf, op: "relation_contains", value: ids.Ann }]))}`, { headers: { cookie } });
  assert.deepEqual(((await res.json()) as RowsResponse).rows.map((r) => r.title), ["X"]);
  assert.equal((await raw("[]")).status, 200);
});

test("DB-4: \"is empty\" and \"is not empty\" return the expected rows for text, number, select and relation", async () => {
  const { find, p } = await seeded();
  assert.deepEqual(await find({ property: p.email, op: "is_empty" }), ["Cy", "Eli"]);
  assert.deepEqual(await find({ property: p.email, op: "is_not_empty" }), ["Ann", "Bo", "Dee"]);
  assert.deepEqual(await find({ property: p.score, op: "is_empty" }), ["Eli"]);
  assert.deepEqual(await find({ property: p.score, op: "is_not_empty" }), ["Ann", "Bo", "Cy", "Dee"]);
  assert.deepEqual(await find({ property: p.status, op: "is_empty" }), ["Dee", "Eli"]);
  assert.deepEqual(await find({ property: p.status, op: "is_not_empty" }), ["Ann", "Bo", "Cy"]);
  // Dee's only link is to a trashed row, so her relation cell shows empty.
  assert.deepEqual(await find({ property: p.company, op: "is_empty" }), ["Dee", "Eli"]);
  assert.deepEqual(await find({ property: p.company, op: "is_not_empty" }), ["Ann", "Bo", "Cy"]);
});

test("DB-4: a row is shown only if it matches all filters", async () => {
  const { find, p, x } = await seeded();
  assert.deepEqual(await find(), ["Ann", "Bo", "Cy", "Dee", "Eli"]);
  assert.deepEqual(
    await find({ property: p.score, op: "gt", value: -10 }, { property: p.company, op: "relation_contains", value: x }, { property: p.status, op: "any_of", value: ["Lead", "Customer"] }),
    ["Ann", "Bo"],
  );
  assert.deepEqual(await find({ property: p.score, op: "gt", value: 5 }, { property: p.status, op: "any_of", value: ["Customer"] }), []);
});

test("DB-4: an unknown property, an operator that does not fit the type or malformed filters get status 400", async () => {
  const { raw, p } = await seeded();
  for (const bad of [
    "not json",
    '{"property":"x"}',
    JSON.stringify([{ property: uuidv7(), op: "contains", value: "a" }]),
    JSON.stringify([{ property: p.score, op: "contains", value: "a" }]),
    JSON.stringify([{ property: p.email, op: "lt", value: 3 }]),
    JSON.stringify([{ property: p.email, op: "equals", value: "3" }]),
    JSON.stringify([{ property: p.status, op: "any_of", value: [] }]),
    JSON.stringify([{ property: p.company, op: "contains", value: "a" }]),
  ]) {
    const res = await raw(bad);
    assert.equal(res.status, 400, bad);
    assert.equal(typeof ((await res.json()) as { error: string }).error, "string");
  }
});
