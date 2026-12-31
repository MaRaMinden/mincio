import assert from "node:assert/strict";
import { test } from "node:test";
import type { Filter, RowsResponse, Sort, View } from "../src/shared/databases.ts";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { parseTableSearch, tableSearch, tableState } from "../src/shared/views.ts";
import type { ChangeEvent } from "../src/server/events.ts";
import { applyMutation } from "../src/server/pages.ts";
import { signedIn as baseSignedIn } from "./helpers.ts";

async function signedIn() {
  const instance = await baseSignedIn("db6@example.org", "Dana");
  const { send, get, userId } = instance;
  const ok = async (m: Mutation) => assert.equal((await send(m)).status, 200, JSON.stringify(m));
  const views = async (d: string) => {
    const res = await get(`/api/databases/${d}/views`);
    assert.equal(res.status, 200);
    return (await res.json()) as View[];
  };
  const rows = (d: string, state: { filters: Filter[]; sort: Sort | null }) => {
    const query = [
      state.filters.length > 0 && `filters=${encodeURIComponent(JSON.stringify(state.filters))}`,
      state.sort && `sort=${encodeURIComponent(JSON.stringify(state.sort))}`,
    ].filter(Boolean).join("&");
    return get(`/api/databases/${d}/rows${query ? `?${query}` : ""}`);
  };
  /** A database "People" with a text property Notes and a number property Score. */
  const database = async () => {
    const d = uuidv7();
    const notes = uuidv7();
    const score = uuidv7();
    await ok({ type: "database.create", id: d, parentId: null, title: "People" });
    await ok({ type: "property.create", id: notes, databaseId: d, name: "Notes", propertyType: "text" });
    await ok({ type: "property.create", id: score, databaseId: d, name: "Score", propertyType: "number" });
    return { d, notes, score };
  };
  return { ...instance, userId, send, ok, get, views, rows, database };
}

test("DB-6: a view whose sort property was deleted opens without a sort and without an error", async () => {
  const { ok, views, rows, database } = await signedIn();
  const { d, score } = await database();
  const v = uuidv7();
  await ok({ type: "view.create", id: v, databaseId: d, name: "Top", filters: [], sort: { property: score, direction: "desc" } });
  await ok({ type: "property.delete", id: score });
  const [view] = await views(d);
  assert.equal(view?.id, v);
  assert.equal(view?.sort, null);
  assert.deepEqual(view?.filters, []);
  const res = await rows(d, view!);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(((await res.json()) as RowsResponse).rows));
});

test("DB-6: a filter on a deleted property is dropped when the view opens, the other filters stay", async () => {
  const { ok, views, rows, database } = await signedIn();
  const { d, notes, score } = await database();
  const v = uuidv7();
  const keep: Filter = { property: notes, op: "contains", value: "x" };
  await ok({ type: "view.create", id: v, databaseId: d, name: "Mixed", filters: [keep, { property: score, op: "gt", value: 3 }], sort: { property: "title", direction: "asc" } });
  await ok({ type: "property.delete", id: score });
  const [view] = await views(d);
  assert.deepEqual(view?.filters, [keep]);
  assert.deepEqual(view?.sort, { property: "title", direction: "asc" });
  assert.equal((await rows(d, view!)).status, 200);
});

test("DB-6: view names are unique within a database ignoring case, and another database may reuse a name", async () => {
  const { ok, send, views, database } = await signedIn();
  const { d } = await database();
  const { d: other } = await database();
  const a = uuidv7();
  const b = uuidv7();
  await ok({ type: "view.create", id: a, databaseId: d, name: "Open leads", filters: [], sort: null });
  const dup = await send({ type: "view.create", id: uuidv7(), databaseId: d, name: " open LEADS ", filters: [], sort: null });
  assert.equal(dup.status, 400);
  assert.match(((await dup.json()) as { error: string }).error, /already exists/);
  assert.equal((await send({ type: "view.create", id: uuidv7(), databaseId: d, name: "  ", filters: [], sort: null })).status, 400);
  await ok({ type: "view.create", id: b, databaseId: d, name: "Customers", filters: [], sort: null });
  assert.equal((await send({ type: "view.rename", id: b, name: "OPEN leads" })).status, 400);
  await ok({ type: "view.rename", id: b, name: "Clients" });
  await ok({ type: "view.rename", id: a, name: "Open Leads" }); // only its own case changes
  await ok({ type: "view.create", id: uuidv7(), databaseId: other, name: "Open leads", filters: [], sort: null });
  assert.deepEqual((await views(d)).map((v) => v.name), ["Open Leads", "Clients"]);
});

test("DB-6: view.create with the same id twice changes nothing, and a deleted view's id cannot be created again", async () => {
  const { ok, views, database } = await signedIn();
  const { d } = await database();
  const v = uuidv7();
  const create: Mutation = { type: "view.create", id: v, databaseId: d, name: "Mine", filters: [], sort: null };
  await ok(create);
  await ok({ type: "view.rename", id: v, name: "Renamed" });
  await ok(create);
  assert.deepEqual((await views(d)).map((x) => [x.id, x.name]), [[v, "Renamed"]]);
  await ok({ type: "view.delete", id: v });
  await ok({ type: "view.delete", id: v });
  await ok(create);
  assert.deepEqual(await views(d), []);
});

test("DB-6: view.update sets absolute filters and sort, and filters or sort that don't fit the database are refused", async () => {
  const { ok, send, views, database } = await signedIn();
  const { d, notes, score } = await database();
  const v = uuidv7();
  await ok({ type: "view.create", id: v, databaseId: d, name: "V", filters: [{ property: notes, op: "is_empty" }], sort: null });
  const update: Mutation = { type: "view.update", id: v, filters: [{ property: score, op: "lt", value: 5 }], sort: { property: score, direction: "asc" } };
  await ok(update);
  await ok(update);
  const [view] = await views(d);
  assert.deepEqual(view?.filters, [{ property: score, op: "lt", value: 5 }]);
  assert.deepEqual(view?.sort, { property: score, direction: "asc" });
  assert.equal((await send({ type: "view.update", id: v, filters: [{ property: uuidv7(), op: "is_empty" }], sort: null })).status, 400);
  assert.equal((await send({ type: "view.update", id: v, filters: [{ property: notes, op: "gt", value: 1 }], sort: null })).status, 400);
  assert.equal((await send({ type: "view.update", id: v, filters: [], sort: { property: uuidv7(), direction: "asc" } })).status, 400);
  assert.equal((await send({ type: "view.create", id: uuidv7(), databaseId: uuidv7(), name: "X", filters: [], sort: null })).status, 400);
  assert.equal((await send({ type: "view.update", id: uuidv7(), filters: [], sort: null })).status, 404);
});

test("DB-6: every view mutation emits the database's change event", async () => {
  const { db, userId, database } = await signedIn();
  const { d, notes } = await database();
  const apply = (m: Mutation) => applyMutation(db, m, userId);
  const only: ChangeEvent[] = [{ type: "database", id: d }];
  const v = uuidv7();
  assert.deepEqual(apply({ type: "view.create", id: v, databaseId: d, name: "V", filters: [], sort: null }), only);
  assert.deepEqual(apply({ type: "view.rename", id: v, name: "W" }), only);
  assert.deepEqual(apply({ type: "view.update", id: v, filters: [{ property: notes, op: "is_empty" }], sort: null }), only);
  assert.deepEqual(apply({ type: "view.delete", id: v }), only);
  // Sent again, nothing changes and nothing is announced (CO-3).
  assert.deepEqual(apply({ type: "view.create", id: v, databaseId: d, name: "V", filters: [], sort: null }), []);
  assert.deepEqual(apply({ type: "view.delete", id: v }), []);
});

test("DB-6: purging a database deletes its views", async () => {
  const { ok, db, database } = await signedIn();
  const { d } = await database();
  await ok({ type: "view.create", id: uuidv7(), databaseId: d, name: "V", filters: [], sort: null });
  await ok({ type: "page.delete", id: d });
  await ok({ type: "page.purge", id: d });
  assert.equal(db.prepare("select count(*) from views where database_id = ?").pluck().get(d), 0);
});

test("DB-6: the URL holds filters and sort, and an open view's saved state applies only when the URL has none", () => {
  const p = uuidv7();
  const filters: Filter[] = [{ property: p, op: "any_of", value: ["Lead", "Won"] }];
  const sort: Sort = { property: p, direction: "desc" };
  const view: View = { id: uuidv7(), name: "Open", filters, sort };
  const none = { filters: [], sort: null };

  // No view: the URL is the state, and an empty state is a bare URL.
  assert.equal(tableSearch({ view: null, override: none }), "");
  const plain = tableSearch({ view: null, override: { filters, sort } });
  assert.deepEqual(parseTableSearch(plain), { view: null, override: { filters, sort } });
  assert.deepEqual(tableState(parseTableSearch(plain), undefined), { filters, sort });
  assert.deepEqual(tableState(parseTableSearch(""), undefined), none);

  // A view without overrides shows its saved state.
  const saved = tableSearch({ view: view.id, override: null });
  assert.equal(saved, `?view=${view.id}`);
  assert.deepEqual(tableState(parseTableSearch(saved), view), { filters, sort });

  // Changes while a view is open live in the URL, also when everything was removed.
  const cleared = tableSearch({ view: view.id, override: none });
  assert.deepEqual(parseTableSearch(cleared), { view: view.id, override: none });
  assert.deepEqual(tableState(parseTableSearch(cleared), view), none);
  const sortOnly = parseTableSearch(`?view=${view.id}&sort=${encodeURIComponent(JSON.stringify(sort))}`);
  assert.deepEqual(tableState(sortOnly, view), { filters: [], sort });

  // Malformed values are ignored rather than breaking the page.
  assert.deepEqual(tableState(parseTableSearch("?filters=%7Bnope&sort=42"), undefined), none);
});

test("DB-6: renaming a select option renames it in saved views; merging two options leaves the name once", async () => {
  const { ok, views, rows, database } = await signedIn();
  const { d, notes } = await database();
  const other = await database();
  const [status, stage, foreign] = [uuidv7(), uuidv7(), uuidv7()];
  for (const [id, databaseId, name] of [[status, d, "Status"], [stage, d, "Stage"], [foreign, other.d, "Status"]] as const) {
    await ok({ type: "property.create", id, databaseId, name, propertyType: "select" });
  }
  for (const value of ["Lead", "Won"]) {
    const row = uuidv7();
    await ok({ type: "row.create", id: row, databaseId: d, title: value });
    await ok({ type: "cell.set", rowId: row, propertyId: status, value });
    await ok({ type: "cell.set", rowId: row, propertyId: stage, value });
  }
  const contains: Filter = { property: notes, op: "contains", value: "Lead" };
  const anyOf = (property: string, ...value: string[]): Filter => ({ property, op: "any_of", value });
  const open = uuidv7();
  const view = async () => (await views(d)).find((v) => v.id === open)!;
  await ok({ type: "view.create", id: open, databaseId: d, name: "Open", filters: [anyOf(status, "Lead", "Won"), anyOf(stage, "Lead"), contains], sort: null });
  await ok({ type: "view.create", id: uuidv7(), databaseId: other.d, name: "Open", filters: [anyOf(foreign, "Lead")], sort: null });

  await ok({ type: "select.renameOption", propertyId: status, from: "Lead", to: "Prospect" });
  assert.deepEqual((await view()).filters, [anyOf(status, "Prospect", "Won"), anyOf(stage, "Lead"), contains]);
  assert.deepEqual((await views(other.d))[0]!.filters, [anyOf(foreign, "Lead")]);

  await ok({ type: "select.renameOption", propertyId: status, from: "Prospect", to: "won" });
  assert.deepEqual((await view()).filters[0], anyOf(status, "Won"));
  const found = (await (await rows(d, { filters: [(await view()).filters[0]!], sort: null })).json()) as RowsResponse;
  assert.equal(found.rows.length, 2);
});
