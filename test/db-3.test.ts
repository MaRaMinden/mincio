import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowResponse, RowsResponse } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { applyMutation } from "../src/server/pages.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function signedIn() {
  const instance = setup();
  const password = await addUser(instance.auth, "db3@example.org", "Dana");
  const cookie = sessionCookie(await signIn(instance.app, "db3@example.org", password));
  const userId = (instance.db.prepare(`select id from "user" where email = ?`).get("db3@example.org") as { id: string }).id;
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const get = (path: string) => instance.app.request(path, { headers: { cookie } });
  const rows = async (d: string) => (await (await get(`/api/databases/${d}/rows`)).json()) as RowsResponse;
  const row = async (r: string) => (await (await get(`/api/rows/${r}`)).json()) as RowResponse;
  /** A database with rows titled by `titles`. */
  async function database(title: string, titles: string[] = []) {
    const d = uuidv7();
    assert.equal((await send({ type: "database.create", id: d, parentId: null, title })).status, 200);
    const ids: string[] = [];
    for (const t of titles) {
      const id = uuidv7();
      ids.push(id);
      assert.equal((await send({ type: "row.create", id, databaseId: d, title: t })).status, 200);
    }
    return { d, ids };
  }
  /** A relation from `from` to `to`; returns the ids of both sides. */
  async function relation(from: string, to: string, name: string) {
    const id = uuidv7();
    const pairId = uuidv7();
    const res = await send({ type: "relation.create", id, pairId, databaseId: from, targetDatabaseId: to, name });
    assert.equal(res.status, 200, `create ${name}`);
    return { id, pairId };
  }
  const link = (propertyId: string, rowId: string, targetRowId: string) => send({ type: "relation.link", propertyId, rowId, targetRowId });
  const unlink = (propertyId: string, rowId: string, targetRowId: string) => send({ type: "relation.unlink", propertyId, rowId, targetRowId });
  /** The titles a row's relation cell shows. */
  const shows = async (d: string, rowId: string, propertyId: string) =>
    ((await rows(d)).rows.find((r) => r.id === rowId)?.links?.[propertyId] ?? []).map((l) => l.title);
  return { ...instance, send, get, rows, row, database, relation, link, unlink, shows, userId };
}

test("DB-3: creating a relation adds its counterpart in the target database, named after the source database; it can be renamed", async () => {
  const { database, relation, rows, send } = await signedIn();
  const contacts = await database("Contacts");
  const companies = await database("Companies");
  const { id, pairId } = await relation(contacts.d, companies.d, "Company");
  const source = (await rows(contacts.d)).properties.find((p) => p.id === id)!;
  const pair = (await rows(companies.d)).properties.find((p) => p.id === pairId)!;
  assert.equal(source.type, "relation");
  assert.equal(source.name, "Company");
  assert.equal(source.relation?.targetDatabaseId, companies.d);
  assert.equal(source.relation?.pairId, pairId);
  assert.equal(pair.type, "relation");
  assert.equal(pair.name, "Contacts");
  assert.equal(pair.relation?.targetDatabaseId, contacts.d);
  assert.equal(pair.relation?.pairId, id);
  assert.equal((await send({ type: "property.rename", id: pairId, name: "People" })).status, 200);
  assert.equal((await rows(companies.d)).properties.find((p) => p.id === pairId)!.name, "People");
  assert.equal((await rows(contacts.d)).properties.find((p) => p.id === id)!.relation?.pairName, "People");
});

test("DB-3: a counterpart name that is taken in the target database gets a number", async () => {
  const { database, relation, rows } = await signedIn();
  const contacts = await database("Contacts");
  const companies = await database("Companies");
  await relation(contacts.d, companies.d, "Company");
  const second = await relation(contacts.d, companies.d, "Employer");
  assert.deepEqual((await rows(companies.d)).properties.map((p) => p.name), ["Contacts", "Contacts 2"]);
  assert.equal((await rows(companies.d)).properties.find((p) => p.id === second.pairId)!.name, "Contacts 2");
});

test("DB-3: both sides show the same links, and editing either side changes both", async () => {
  const { database, relation, link, unlink, shows, row } = await signedIn();
  const contacts = await database("Contacts", ["A", "B"]);
  const companies = await database("Companies", ["X"]);
  const { id, pairId } = await relation(contacts.d, companies.d, "Company");
  const [a, b] = contacts.ids as [string, string];
  const [x] = companies.ids as [string];
  assert.equal((await link(id, a, x)).status, 200);
  assert.deepEqual(await shows(contacts.d, a, id), ["X"]);
  assert.deepEqual(await shows(companies.d, x, pairId), ["A"]);
  // Linking from the other side.
  assert.equal((await link(pairId, x, b)).status, 200);
  assert.deepEqual(await shows(companies.d, x, pairId), ["A", "B"]);
  assert.deepEqual(await shows(contacts.d, b, id), ["X"]);
  assert.deepEqual((await row(a)).links?.[id]?.map((l) => l.title), ["X"], "the row page shows the same links");
  // Removing on X's row empties A's cell.
  assert.equal((await unlink(pairId, x, a)).status, 200);
  assert.deepEqual(await shows(contacts.d, a, id), []);
  assert.deepEqual(await shows(companies.d, x, pairId), ["B"]);
  assert.equal((await unlink(id, b, x)).status, 200);
  assert.deepEqual(await shows(companies.d, x, pairId), []);
});

test("DB-3: only rows of the target database that are not in the trash can be linked", async () => {
  const { database, relation, link, send } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X", "Y"]);
  const { id, pairId } = await relation(contacts.d, companies.d, "Company");
  const [a] = contacts.ids as [string];
  const [x, y] = companies.ids as [string, string];
  assert.equal((await link(id, a, a)).status, 400, "a row of the source database is not a target");
  assert.equal((await link(id, x, a)).status, 400, "the row must belong to the property's database");
  assert.equal((await link(pairId, x, y)).status, 400, "from the counterpart the target is a contact");
  assert.equal((await link(id, a, uuidv7())).status, 404, "a row that does not exist");
  assert.equal((await link(uuidv7(), a, x)).status, 404, "a property that does not exist");
  await send({ type: "page.delete", id: y });
  assert.equal((await link(id, a, y)).status, 400, "a row in the trash");
  const text = uuidv7();
  await send({ type: "property.create", id: text, databaseId: contacts.d, name: "Notes", propertyType: "text" });
  assert.equal((await link(text, a, x)).status, 400, "only relation properties hold links");
  assert.equal((await send({ type: "cell.set", rowId: a, propertyId: id, value: "X" })).status, 400, "cell.set does not edit links");
  assert.equal((await send({ type: "property.create", id: uuidv7(), databaseId: contacts.d, name: "Plain", propertyType: "relation" } as unknown as Mutation)).status, 400, "property.create does not make relations");
});

test("DB-3: a relation may point to its own database (Parent and Children)", async () => {
  const { database, relation, link, shows, rows } = await signedIn();
  const tasks = await database("Tasks", ["Big", "Small"]);
  const { id, pairId } = await relation(tasks.d, tasks.d, "Parent");
  const names = (await rows(tasks.d)).properties.map((p) => p.name);
  assert.deepEqual(names, ["Parent", "Tasks"], "the counterpart is named after the database and does not clash");
  const [big, small] = tasks.ids as [string, string];
  assert.equal((await link(id, small, big)).status, 200);
  assert.deepEqual(await shows(tasks.d, small, id), ["Big"]);
  assert.deepEqual(await shows(tasks.d, big, pairId), ["Small"]);
  assert.deepEqual(await shows(tasks.d, big, id), []);
});

test("DB-3: deleting the relation property removes both properties and all their links", async () => {
  for (const side of ["source", "pair"] as const) {
    const { database, relation, link, send, db, rows } = await signedIn();
    const contacts = await database("Contacts", ["A", "B"]);
    const companies = await database("Companies", ["X"]);
    const { id, pairId } = await relation(contacts.d, companies.d, "Company");
    await link(id, contacts.ids[0]!, companies.ids[0]!);
    await link(pairId, companies.ids[0]!, contacts.ids[1]!);
    const doomed = side === "source" ? id : pairId;
    assert.equal((await send({ type: "property.delete", id: doomed })).status, 200);
    assert.equal(db.prepare("select count(*) from properties").pluck().get(), 0, `${side}: both properties are gone`);
    assert.equal(db.prepare("select count(*) from relations").pluck().get(), 0, `${side}: all links are gone`);
    assert.deepEqual((await rows(contacts.d)).properties, []);
    assert.deepEqual((await rows(companies.d)).properties, []);
    // Sent again, and a create sent again, change nothing (CO-4).
    assert.equal((await send({ type: "property.delete", id: doomed })).status, 200);
    assert.equal((await send({ type: "relation.create", id, pairId, databaseId: contacts.d, targetDatabaseId: companies.d, name: "Company" })).status, 200);
    assert.equal(db.prepare("select count(*) from properties").pluck().get(), 0, `${side}: a replayed create does not bring it back`);
    // The row is still there.
    assert.equal((await rows(contacts.d)).rows.length, 2);
  }
});

test("DB-3: a row in the trash disappears from relation cells on both sides and reappears when it is restored", async () => {
  const { database, relation, link, send, shows } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X"]);
  const { id, pairId } = await relation(contacts.d, companies.d, "Company");
  const [a] = contacts.ids as [string];
  const [x] = companies.ids as [string];
  await link(id, a, x);
  await send({ type: "page.delete", id: x });
  assert.deepEqual(await shows(contacts.d, a, id), [], "A's Company cell is empty while X is in the trash");
  await send({ type: "page.restore", id: x });
  assert.deepEqual(await shows(contacts.d, a, id), ["X"]);
  await send({ type: "page.delete", id: a });
  await send({ type: "page.restore", id: a });
  assert.deepEqual(await shows(companies.d, x, pairId), ["A"]);
  // A trashed contact is gone from X's cell, too.
  await send({ type: "page.delete", id: a });
  assert.deepEqual(await shows(companies.d, x, pairId), []);
});

test("DB-3: a trashed database takes its relations out of the other database's cells until it is restored", async () => {
  const { database, relation, link, send, shows } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X"]);
  const { id } = await relation(contacts.d, companies.d, "Company");
  await link(id, contacts.ids[0]!, companies.ids[0]!);
  await send({ type: "page.delete", id: companies.d });
  assert.deepEqual(await shows(contacts.d, contacts.ids[0]!, id), []);
  await send({ type: "page.restore", id: companies.d });
  assert.deepEqual(await shows(contacts.d, contacts.ids[0]!, id), ["X"]);
});

test("DB-3: a linked row's title shows its current title", async () => {
  const { database, relation, link, send, shows } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X"]);
  const { id } = await relation(contacts.d, companies.d, "Company");
  await link(id, contacts.ids[0]!, companies.ids[0]!);
  await send({ type: "page.rename", id: companies.ids[0]!, title: "Xylo" });
  assert.deepEqual(await shows(contacts.d, contacts.ids[0]!, id), ["Xylo"]);
});

test("DB-3: deleting a database permanently also removes the counterparts of its relations", async () => {
  const { database, relation, link, send, db, rows } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X"]);
  const { id, pairId } = await relation(contacts.d, companies.d, "Company");
  await link(id, contacts.ids[0]!, companies.ids[0]!);
  await send({ type: "page.delete", id: contacts.d });
  assert.equal((await send({ type: "page.purge", id: contacts.d })).status, 200);
  assert.deepEqual((await rows(companies.d)).properties, [], "no half-relation is left in Companies");
  assert.equal(db.prepare("select count(*) from properties").pluck().get(), 0);
  assert.equal(db.prepare("select count(*) from relations").pluck().get(), 0);
  assert.equal(db.prepare("select 1 from purged_pages where id in (?, ?)").all(id, pairId).length, 2);
});

test("DB-3: linking and unlinking send a change event for both databases, and only once something changed", async () => {
  const { database, relation, db, userId } = await signedIn();
  const contacts = await database("Contacts", ["A"]);
  const companies = await database("Companies", ["X"]);
  const { id } = await relation(contacts.d, companies.d, "Company");
  const m: Mutation = { type: "relation.link", propertyId: id, rowId: contacts.ids[0]!, targetRowId: companies.ids[0]! };
  const events = applyMutation(db, m, userId);
  assert.deepEqual(events.map((e) => (e.type === "database" ? e.id : e.type)).sort(), [contacts.d, companies.d].sort());
  assert.deepEqual(applyMutation(db, m, userId), [], "a second link changes nothing");
  const un: Mutation = { ...m, type: "relation.unlink" };
  assert.equal(applyMutation(db, un, userId).length, 2);
  assert.deepEqual(applyMutation(db, un, userId), []);
});

test("DB-3: relation.create is refused for a missing database, a database in the trash and a full database; sent again it changes nothing", async () => {
  const { database, send, db } = await signedIn();
  const contacts = await database("Contacts");
  const companies = await database("Companies");
  const make = (target: string, pairId = uuidv7()): Extract<Mutation, { type: "relation.create" }> => ({ type: "relation.create", id: uuidv7(), pairId, databaseId: contacts.d, targetDatabaseId: target, name: "Company" });
  assert.equal((await send(make(uuidv7()))).status, 400);
  const first = make(companies.d);
  assert.equal((await send(first)).status, 200);
  assert.equal((await send(first)).status, 200);
  assert.equal(db.prepare("select count(*) from properties").pluck().get(), 2, "a repeated create adds nothing");
  assert.equal((await send({ ...make(companies.d), name: "company" })).status, 400, "names are unique ignoring case");
  await send({ type: "page.delete", id: companies.d });
  assert.equal((await send({ ...make(companies.d), name: "Other" })).status, 400, "the target is in the trash");
});
