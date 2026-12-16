import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function signedIn() {
  const instance = setup();
  const password = await addUser(instance.auth, "db7@example.org", "Dana");
  const cookie = sessionCookie(await signIn(instance.app, "db7@example.org", password));
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const get = (path: string) => instance.app.request(path, { headers: { cookie } });
  return { ...instance, send, get };
}

type Rows = { rows: { id: string; title: string }[]; total: number };

/** A database with seven rows "Row 1" to "Row 7" in creation order. */
async function seven() {
  const s = await signedIn();
  const d = uuidv7();
  await s.send({ type: "database.create", id: d, parentId: null, title: "Leads" });
  const ids: string[] = [];
  for (let i = 1; i <= 7; i++) {
    const id = uuidv7();
    ids.push(id);
    await s.send({ type: "row.create", id, databaseId: d, title: `Row ${i}` });
    s.db.prepare("update pages set created_at = ? where id = ?").run(`2026-01-01T00:00:0${i}.000Z`, id);
  }
  return { ...s, d, ids };
}

test("DB-7: the rows endpoint returns the requested slice for a given limit and offset", async () => {
  const { get, d } = await seven();
  const titles = async (query: string) => {
    const res = await get(`/api/databases/${d}/rows${query}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Rows;
    return { titles: body.rows.map((r) => r.title), total: body.total };
  };
  assert.deepEqual(await titles("?limit=3&offset=2"), { titles: ["Row 3", "Row 4", "Row 5"], total: 7 });
  assert.deepEqual(await titles("?limit=3&offset=6"), { titles: ["Row 7"], total: 7 });
  assert.deepEqual(await titles("?limit=3&offset=20"), { titles: [], total: 7 });
  assert.deepEqual(await titles("?limit=2"), { titles: ["Row 1", "Row 2"], total: 7 });
  assert.deepEqual(await titles("?offset=5"), { titles: ["Row 6", "Row 7"], total: 7 });
  assert.equal((await titles("")).titles.length, 7);
});

test("DB-7: the rows endpoint refuses a limit or offset that is not a whole number", async () => {
  const { get, d } = await seven();
  for (const query of ["limit=0", "limit=-1", "limit=1.5", "limit=abc", "offset=-1", "offset=x", "offset=2.5"]) {
    const res = await get(`/api/databases/${d}/rows?${query}`);
    assert.equal(res.status, 400, query);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /limit|offset/i);
  }
});

test("DB-7: deleting a row puts it in the trash with its body and cells, and restoring brings both back", async () => {
  const { send, get, db, d, ids } = await seven();
  const property = uuidv7();
  await send({ type: "property.create", id: property, databaseId: d, name: "Note", propertyType: "text" });
  await send({ type: "cell.set", rowId: ids[0]!, propertyId: property, value: "kept" });
  const doc = Buffer.from("body of row one");
  db.prepare("update pages set doc = ?, plain_text = ? where id = ?").run(doc, "body of row one", ids[0]!);

  assert.equal((await send({ type: "page.delete", id: ids[0]! })).status, 200);
  let rows = (await (await get(`/api/databases/${d}/rows`)).json()) as Rows;
  assert.equal(rows.total, 6);
  assert.ok(!rows.rows.some((r) => r.id === ids[0]));
  const trash = (await (await get("/api/trash")).json()) as { pages: { id: string; kind: string; title: string }[] };
  assert.deepEqual(trash.pages.filter((p) => p.id === ids[0]).map((p) => p.kind), ["row"]);
  const stored = db.prepare("select doc, plain_text from pages where id = ?").get(ids[0]!) as { doc: Buffer; plain_text: string };
  assert.equal(stored.plain_text, "body of row one");

  assert.equal((await send({ type: "page.restore", id: ids[0]! })).status, 200);
  rows = (await (await get(`/api/databases/${d}/rows`)).json()) as Rows;
  assert.equal(rows.total, 7);
  const restored = rows as unknown as { rows: { id: string; cells: Record<string, string> }[] };
  assert.equal(restored.rows.find((r) => r.id === ids[0])?.cells[property], "kept");
  const body = db.prepare("select doc from pages where id = ?").get(ids[0]!) as { doc: Buffer };
  assert.deepEqual(body.doc, doc);
});
