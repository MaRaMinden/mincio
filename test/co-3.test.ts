import assert from "node:assert/strict";
import { test } from "node:test";
import type { RowsResponse } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { databaseChanged } from "../src/server/events.ts";
import type { ChangeEvent } from "../src/server/events.ts";
import { applyMutation } from "../src/server/pages.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function instance() {
  const s = setup();
  const password = await addUser(s.auth, "co3@example.org", "Cleo");
  const userId = (s.db.prepare(`select id from "user" where email = ?`).get("co3@example.org") as { id: string }).id;
  const apply = (m: Mutation) => applyMutation(s.db, m, userId);
  const d = uuidv7();
  const row = uuidv7();
  const note = uuidv7();
  const status = uuidv7();
  apply({ type: "database.create", id: d, parentId: null, title: "Leads" });
  apply({ type: "property.create", id: note, databaseId: d, name: "Note", propertyType: "text" });
  apply({ type: "property.create", id: status, databaseId: d, name: "Status", propertyType: "select" });
  apply({ type: "row.create", id: row, databaseId: d, title: "Acme" });
  return { ...s, apply, userId, password, d, row, note, status };
}

const only = (d: string): ChangeEvent[] => [{ type: "database", id: d }];

test("CO-3: databaseChanged names each database once", () => {
  assert.deepEqual(databaseChanged("a"), [{ type: "database", id: "a" }]);
  assert.deepEqual(databaseChanged("a", "b", "a"), [
    { type: "database", id: "a" },
    { type: "database", id: "b" },
  ]);
});

test("CO-3: every row, cell and property mutation emits one event naming its database", async () => {
  const { apply, d, row, note, status } = await instance();
  const extra = uuidv7();
  const r2 = uuidv7();
  const steps: Mutation[] = [
    { type: "row.create", id: r2, databaseId: d, title: "Beta" },
    { type: "page.rename", id: r2, title: "Beta 2" },
    { type: "property.create", id: extra, databaseId: d, name: "Score", propertyType: "number" },
    { type: "property.rename", id: extra, name: "Points" },
    { type: "cell.set", rowId: row, propertyId: note, value: "hello" },
    { type: "cell.set", rowId: row, propertyId: status, value: "Lead" },
    { type: "select.renameOption", propertyId: status, from: "Lead", to: "Prospect" },
    { type: "select.deleteOption", propertyId: status, name: "Prospect" },
    { type: "page.delete", id: r2 },
    { type: "page.restore", id: r2 },
    { type: "page.delete", id: r2 },
    { type: "page.purge", id: r2 },
    { type: "property.delete", id: extra },
  ];
  for (const m of steps) assert.deepEqual(apply(m), only(d), m.type);
});

test("CO-3: sending a mutation again emits no event", async () => {
  const { apply, d, row, note } = await instance();
  const m: Mutation = { type: "cell.set", rowId: row, propertyId: note, value: "same" };
  assert.deepEqual(apply(m), only(d));
  assert.deepEqual(apply(m), []);
});

test("CO-3: trashing, restoring or purging a page that holds a database emits an event for that database", async () => {
  const { apply, d } = await instance();
  const parent = uuidv7();
  const inner = uuidv7();
  const innerRow = uuidv7();
  apply({ type: "page.create", id: parent, parentId: null, title: "Folder" });
  apply({ type: "database.create", id: inner, parentId: parent, title: "Inner" });
  apply({ type: "row.create", id: innerRow, databaseId: inner, title: "R" });
  for (const type of ["page.delete", "page.restore", "page.delete", "page.purge"] as const) {
    const events = apply({ type, id: parent });
    assert.ok(events.some((e) => e.type === "tree"), `${type}: tree`);
    assert.ok(events.some((e) => e.type === "database" && e.id === inner), `${type}: inner database`);
    assert.ok(!events.some((e) => e.type === "database" && e.id === d), `${type}: other database untouched`);
  }
});

test("CO-3: two saves of the same cell both succeed and the later one is stored", async () => {
  const { app, auth, password, d, row, note } = await instance();
  const passwordB = await addUser(auth, "co3b@example.org", "Bo");
  const cookieA = sessionCookie(await signIn(app, "co3@example.org", password));
  const cookieB = sessionCookie(await signIn(app, "co3b@example.org", passwordB));
  const send = (cookie: string, value: string) =>
    app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ type: "cell.set", rowId: row, propertyId: note, value }),
    });
  assert.equal((await send(cookieA, "from A")).status, 200);
  assert.equal((await send(cookieB, "from B")).status, 200);
  const rows = (await (await app.request(`/api/databases/${d}/rows`, { headers: { cookie: cookieA } })).json()) as RowsResponse;
  assert.equal(rows.rows[0].cells[note], "from B");
});

test("CO-3: a cell change reaches another user's event stream as a database event", async () => {
  const s = await instance();
  const cookie = sessionCookie(await signIn(s.app, "co3@example.org", s.password));
  const controller = new AbortController();
  const response = await s.app.request("/api/events", { headers: { cookie }, signal: controller.signal });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  while (!received.includes("event: ready")) received += (await reader.read()).value;
  const res = await s.app.request("/api/mutations", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ type: "cell.set", rowId: s.row, propertyId: s.note, value: "x" }),
  });
  assert.equal(res.status, 200);
  while (!received.includes("event: change")) received += (await reader.read()).value;
  assert.ok(received.includes(JSON.stringify({ type: "database", id: s.d })));
  controller.abort();
  await reader.cancel().catch(() => {});
});

test("CO-3: moving a column and creating, linking and unlinking a relation emit events for every database they change", async () => {
  const { apply, d, row, note, status } = await instance();
  const other = uuidv7();
  const otherRow = uuidv7();
  apply({ type: "database.create", id: other, parentId: null, title: "Deals" });
  apply({ type: "row.create", id: otherRow, databaseId: other, title: "Deal" });
  const names = (events: ChangeEvent[]) => events.map((e) => (e.type === "database" ? e.id : e.type)).sort();
  assert.deepEqual(apply({ type: "property.move", databaseId: d, positions: [{ id: note, position: 2 }, { id: status, position: 1 }] }), only(d));

  const [rel, pair] = [uuidv7(), uuidv7()];
  assert.deepEqual(names(apply({ type: "relation.create", id: rel, pairId: pair, databaseId: d, targetDatabaseId: other, name: "Deals" })), [d, other].sort());
  assert.deepEqual(names(apply({ type: "relation.link", propertyId: rel, rowId: row, targetRowId: otherRow })), [d, other].sort());
  assert.deepEqual(names(apply({ type: "relation.unlink", propertyId: rel, rowId: row, targetRowId: otherRow })), [d, other].sort());
  assert.deepEqual(apply({ type: "relation.unlink", propertyId: rel, rowId: row, targetRowId: otherRow }), [], "a repeat changes nothing");
});
