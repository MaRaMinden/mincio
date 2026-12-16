import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowsResponse, Sort } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function signedIn() {
  const instance = setup();
  const password = await addUser(instance.auth, "db5@example.org", "Dana");
  const cookie = sessionCookie(await signIn(instance.app, "db5@example.org", password));
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(m) });
  const get = (path: string) => instance.app.request(path, { headers: { cookie } });
  const sorted = (d: string, sort: Sort | string) =>
    get(`/api/databases/${d}/rows?sort=${encodeURIComponent(typeof sort === "string" ? sort : JSON.stringify(sort))}`);
  const titles = async (d: string, sort?: Sort) => {
    const res = sort ? await sorted(d, sort) : await get(`/api/databases/${d}/rows`);
    assert.equal(res.status, 200);
    return ((await res.json()) as RowsResponse).rows.map((r) => r.title);
  };
  const database = async () => {
    const d = uuidv7();
    assert.equal((await send({ type: "database.create", id: d, parentId: null, title: "People" })).status, 200);
    return d;
  };
  const property = async (databaseId: string, name: string, type: "text" | "number" | "select") => {
    const id = uuidv7();
    assert.equal((await send({ type: "property.create", id, databaseId, name, propertyType: type })).status, 200);
    return id;
  };
  /** Creates rows in order; each is `[title, value]` for the given property (value null = empty cell). */
  const rowsWith = async (d: string, p: string | null, data: [string, string | null][]) => {
    for (const [title, value] of data) {
      const id = uuidv7();
      await send({ type: "row.create", id, databaseId: d, title });
      if (p && value !== null) assert.equal((await send({ type: "cell.set", rowId: id, propertyId: p, value })).status, 200);
    }
  };
  const positions = async (d: string) => ((await (await get(`/api/databases/${d}/rows`)).json()) as RowsResponse).properties.map((p) => p.name);
  return { ...instance, send, get, sorted, titles, database, property, rowsWith, positions };
}

test("DB-5: sorting puts empty values last in both directions", async () => {
  const { database, property, rowsWith, titles } = await signedIn();
  const d = await database();
  const text = await property(d, "Note", "text");
  const num = await property(d, "Score", "number");
  const sel = await property(d, "Status", "select");
  await rowsWith(d, text, [["c", "b"], ["e", null], ["a", "A"], ["d", "c"]]);
  assert.deepEqual(await titles(d, { property: text, direction: "asc" }), ["a", "c", "d", "e"]);
  assert.deepEqual(await titles(d, { property: text, direction: "desc" }), ["d", "c", "a", "e"]);

  const d2 = await database();
  const n2 = await property(d2, "Score", "number");
  await rowsWith(d2, n2, [["none", null], ["ten", "10"], ["neg", "-3.5"], ["two", "2"]]);
  assert.deepEqual(await titles(d2, { property: n2, direction: "asc" }), ["neg", "two", "ten", "none"]);
  assert.deepEqual(await titles(d2, { property: n2, direction: "desc" }), ["ten", "two", "neg", "none"]);

  const d3 = await database();
  const s3 = await property(d3, "Status", "select");
  await rowsWith(d3, s3, [["x", null], ["y", "lead"], ["z", "Customer"]]);
  assert.deepEqual(await titles(d3, { property: s3, direction: "asc" }), ["z", "y", "x"]);
  assert.deepEqual(await titles(d3, { property: s3, direction: "desc" }), ["y", "z", "x"]);

  const d4 = await database();
  await rowsWith(d4, null, [["", null], ["Bo", null], ["al", null]]);
  assert.deepEqual(await titles(d4, { property: "title", direction: "asc" }), ["al", "Bo", ""]);
  assert.deepEqual(await titles(d4, { property: "title", direction: "desc" }), ["Bo", "al", ""]);
  void num; void sel;
});

test("DB-5: text sorts ignoring case and accents", async () => {
  const { database, rowsWith, titles } = await signedIn();
  const d = await database();
  await rowsWith(d, null, [["zebra", null], ["Äpfel", null], ["Banane", null], ["Zoo", null], ["apfel", null], ["Straße", null], ["Strasse", null]]);
  assert.deepEqual(await titles(d, { property: "title", direction: "asc" }), ["Äpfel", "apfel", "Banane", "Straße", "Strasse", "zebra", "Zoo"]);
});

test("DB-5: without a sort rows appear in creation order, and ties keep creation order", async () => {
  const { database, property, rowsWith, titles } = await signedIn();
  const d = await database();
  const p = await property(d, "Note", "text");
  await rowsWith(d, p, [["third", "x"], ["first", "x"], ["second", "a"]]);
  assert.deepEqual(await titles(d), ["third", "first", "second"]);
  assert.deepEqual(await titles(d, { property: p, direction: "asc" }), ["second", "third", "first"]);
  assert.deepEqual(await titles(d, { property: p, direction: "desc" }), ["third", "first", "second"]);
});

test("DB-5: the rows endpoint refuses malformed or unknown sorts, and a sort on a relation", async () => {
  const { database, property, sorted, send } = await signedIn();
  const d = await database();
  const p = await property(d, "Note", "text");
  assert.equal((await sorted(d, "not json")).status, 400);
  assert.equal((await sorted(d, { property: p, direction: "sideways" } as unknown as Sort)).status, 400);
  assert.equal((await sorted(d, { property: uuidv7(), direction: "asc" })).status, 400);
  const other = await database();
  const rel = uuidv7();
  assert.equal((await send({ type: "relation.create", id: rel, pairId: uuidv7(), databaseId: d, targetDatabaseId: other, name: "Link" })).status, 200);
  assert.equal((await sorted(d, { property: rel, direction: "asc" })).status, 400);
  assert.equal((await sorted(d, { property: p, direction: "asc" })).status, 200);
});

test("DB-5: property.move sets absolute positions, and sending it twice changes nothing", async () => {
  const { database, property, send, positions, get } = await signedIn();
  const d = await database();
  const a = await property(d, "A", "text");
  const b = await property(d, "B", "text");
  const c = await property(d, "C", "text");
  const all = async () => ((await (await get(`/api/databases/${d}/rows`)).json()) as RowsResponse).properties;
  const [pa, pb] = (await all()).filter((p) => p.id === a || p.id === b);
  const move: Mutation = { type: "property.move", databaseId: d, positions: [{ id: a, position: pb!.position }, { id: b, position: pa!.position }] };
  assert.equal((await send(move)).status, 200);
  assert.deepEqual(await positions(d), ["B", "A", "C"]);
  const once = await all();
  assert.equal((await send(move)).status, 200);
  assert.deepEqual(await all(), once);
  void c;
});

test("DB-5: property.move refuses a property of another database and skips a deleted one", async () => {
  const { database, property, send, positions } = await signedIn();
  const d = await database();
  const other = await database();
  const a = await property(d, "A", "text");
  await property(d, "B", "text");
  const foreign = await property(other, "F", "text");
  const refused = await send({ type: "property.move", databaseId: d, positions: [{ id: foreign, position: 1 }] });
  assert.equal(refused.status, 400);
  assert.equal((await send({ type: "property.move", databaseId: uuidv7(), positions: [{ id: a, position: 1 }] })).status, 400);
  assert.equal((await send({ type: "property.delete", id: a })).status, 200);
  assert.equal((await send({ type: "property.move", databaseId: d, positions: [{ id: a, position: 5 }] })).status, 200);
  assert.deepEqual(await positions(d), ["B"]);
});
