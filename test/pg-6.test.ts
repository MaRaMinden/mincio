import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { uuidv7 } from "../src/shared/uuid.ts";
import { openPage, signedIn as baseSignedIn, typeParagraph, until } from "./helpers.ts";

type Sent = { type: string; [key: string]: unknown };
type TrashEntry = { id: string; kind: string; title: string; deletedAt: string };

async function signedIn() {
  const instance = await baseSignedIn("pg6@example.org", "Pat");
  const { cookie } = instance;
  const send = (m: Sent) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const trash = async () =>
    ((await (await instance.app.request("/api/trash", { headers: { cookie } })).json()) as { pages: TrashEntry[] }).pages;
  const tree = async () =>
    (
      (await (await instance.app.request("/api/pages", { headers: { cookie } })).json()) as {
        pages: { id: string; parentId: string | null; title: string }[];
      }
    ).pages;
  const create = async (title: string, parentId: string | null) => {
    const id = uuidv7();
    assert.equal((await send({ type: "page.create", id, parentId, title })).status, 200);
    return id;
  };
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 5));
  const parentOf = (id: string) =>
    (instance.db.prepare("select parent_id from pages where id = ?").get(id) as { parent_id: string | null } | undefined)?.parent_id;
  const exists = (id: string) => instance.db.prepare("select 1 from pages where id = ?").get(id) !== undefined;
  return { ...instance, cookie, send, trash, tree, create, sleep, parentOf, exists };
}

test("PG-6: permanent deletion leaves no records of the set in pages, cell_values, relations or files", async () => {
  const instance = await signedIn();
  const { send, create, db, sleep, parentOf, exists, tree, trash } = instance;
  const root = await create("Doomed", null);
  const sub1 = await create("Sub 1", root);
  const sub2 = await create("Sub 2", sub1);
  const database = await create("Doomed database", root);
  db.prepare("update pages set kind = 'database' where id = ?").run(database);
  const rows = [uuidv7(), uuidv7()];
  for (const row of rows) {
    db.prepare(
      "insert into pages (id, parent_id, kind, title, created_at, updated_at) values (?, ?, 'row', 'A row', '', '')",
    ).run(row, database);
  }
  // PG-5: the set's page bodies hold images; one image is also used by an unrelated page.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const [ownImage, sharedImage, otherImage] = [uuidv7(), uuidv7(), uuidv7()];
  for (const imageId of [ownImage, sharedImage, otherImage]) {
    const response = await instance.app.request(`/api/files/${imageId}`, { method: "PUT", headers: { cookie: instance.cookie }, body: png });
    assert.equal(response.status, 200);
  }
  const bodyWith = (...ids: string[]) => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    for (const imageId of ids) {
      const node = new Y.XmlElement("image");
      node.setAttribute("src", `/files/${imageId}`);
      fragment.push([node]);
    }
    return Buffer.from(Y.encodeStateAsUpdate(doc));
  };
  const setBody = (id: string, ...ids: string[]) => db.prepare("update pages set doc = ? where id = ?").run(bodyWith(...ids), id);
  setBody(sub2, ownImage, sharedImage);
  const earlier = await create("Trashed earlier", root);
  assert.equal((await send({ type: "page.delete", id: earlier })).status, 200);
  await sleep();
  const unrelated = await create("Unrelated", null);
  setBody(unrelated, sharedImage, otherImage);

  // M2: the set's rows have a cell value and a link, and the database has a property and a view.
  const [text, relation, view] = [uuidv7(), uuidv7(), uuidv7()];
  db.prepare("insert into properties (id, database_id, name, type, position) values (?, ?, 'Notes', 'text', 1)").run(text, database);
  db.prepare("insert into properties (id, database_id, name, type, position) values (?, ?, 'Peer', 'relation', 2)").run(relation, database);
  db.prepare("insert into cell_values (row_id, property_id, text_value) values (?, ?, 'x')").run(rows[0], text);
  db.prepare("insert into relations (row_id, property_id, target_row_id) values (?, ?, ?)").run(rows[0], relation, rows[1]);
  db.prepare("insert into views (id, database_id, name) values (?, ?, 'All')").run(view, database);

  assert.equal((await send({ type: "page.delete", id: root })).status, 200);
  assert.equal((await send({ type: "page.purge", id: root })).status, 200);

  for (const id of [root, sub1, sub2, database, ...rows]) assert.equal(exists(id), false, `page ${id} is gone`);
  assert.equal(exists(unrelated), true);
  // The sub-page that was trashed on its own survives, at the top level, in the trash.
  assert.equal(exists(earlier), true);
  assert.equal(parentOf(earlier), null);
  assert.deepEqual((await trash()).map((e) => e.id), [earlier]);
  assert.deepEqual((await tree()).map((p) => p.id), [unrelated]);

  // PG-5: the set's images are gone; images another page still shows stay.
  const hasFile = (id: string) => db.prepare("select 1 from files where id = ?").get(id) !== undefined;
  assert.equal(hasFile(ownImage), false, "an image only the set used is deleted");
  assert.equal(hasFile(sharedImage), true, "an image an unrelated page also shows stays");
  assert.equal(hasFile(otherImage), true);

  for (const table of ["properties", "cell_values", "relations", "views"]) {
    assert.equal(db.prepare(`select count(*) from ${table}`).pluck().get(), 0, `${table} of the set are gone`);
  }
});

test("PG-6: the trash lists each deleted set once, with its title and date", async () => {
  const { send, create, trash, sleep } = await signedIn();
  assert.deepEqual(await trash(), []);
  const a = await create("Alpha", null);
  const a1 = await create("Alpha child", a);
  const b = await create("Beta", null);
  await send({ type: "page.delete", id: a });
  await sleep();
  await send({ type: "page.delete", id: b });
  const listed = await trash();
  assert.deepEqual(listed.map((e) => [e.id, e.title, e.kind]), [[b, "Beta", "page"], [a, "Alpha", "page"]]);
  assert.ok(!listed.some((e) => e.id === a1), "sub-pages are not listed on their own");
  for (const e of listed) assert.ok(!Number.isNaN(Date.parse(e.deletedAt)));
  assert.ok(listed[0].deletedAt > listed[1].deletedAt, "newest first");
});

test("PG-6: restoring brings back the whole set at its old place, but not a sub-page deleted on its own before", async () => {
  const { send, create, tree, trash, sleep } = await signedIn();
  const top = await create("Top", null);
  const root = await create("Set root", top);
  const child = await create("Set child", root);
  const earlier = await create("Earlier", root);
  await send({ type: "page.delete", id: earlier });
  await sleep();
  await send({ type: "page.delete", id: root });
  assert.deepEqual((await trash()).map((e) => e.id).sort(), [root, earlier].sort());

  assert.equal((await send({ type: "page.restore", id: root })).status, 200);
  const restored = await tree();
  assert.deepEqual(
    restored.map((p) => [p.id, p.parentId]).sort(),
    [[top, null], [root, top], [child, root]].sort(),
  );
  assert.deepEqual((await trash()).map((e) => e.id), [earlier]);

  // The earlier sub-page can be restored on its own, and then sits under its old parent.
  assert.equal((await send({ type: "page.restore", id: earlier })).status, 200);
  assert.ok((await tree()).some((p) => p.id === earlier && p.parentId === root));
  assert.deepEqual(await trash(), []);
});

test("PG-6: restoring puts the set at the top level when its old parent is permanently deleted, and waits for a parent in the trash", async () => {
  const { send, create, tree, sleep, db, parentOf } = await signedIn();
  // Old parent in the trash: a sub-page deleted first, then its parent on its own. The parent
  // must come back first, so a restore never moves a page (CO-4: a replay changes nothing).
  const parent = await create("Parent", null);
  const child = await create("Child", parent);
  await send({ type: "page.delete", id: child });
  await sleep();
  await send({ type: "page.delete", id: parent });
  const refused = await send({ type: "page.restore", id: child });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /Restore its parent page first/);
  assert.equal((await send({ type: "page.restore", id: parent })).status, 200);
  assert.equal((await send({ type: "page.restore", id: child })).status, 200);
  assert.deepEqual((await tree()).map((p) => [p.id, p.parentId]).sort(), [[child, parent], [parent, null]].sort());

  // Old parent permanently deleted: the child was in the parent's own set, so
  // simulate a parent that no longer exists by purging the parent while the child is trashed earlier.
  const parent2 = await create("Parent 2", null);
  const child2 = await create("Child 2", parent2);
  await send({ type: "page.delete", id: child2 });
  await sleep();
  await send({ type: "page.delete", id: parent2 });
  assert.equal((await send({ type: "page.purge", id: parent2 })).status, 200);
  assert.equal(parentOf(child2), null);
  assert.equal((await send({ type: "page.restore", id: child2 })).status, 200);
  assert.ok((await tree()).some((p) => p.id === child2 && p.parentId === null));
  assert.equal((db.prepare("select deleted_at from pages where id = ?").get(child2) as { deleted_at: string | null }).deleted_at, null);
});

test("PG-6: restore and permanent deletion are idempotent and refuse pages that are not in the trash", async () => {
  const { send, create, tree, trash, exists } = await signedIn();
  const page = await create("Page", null);
  const missing = uuidv7();

  // Not in the trash: restore does nothing, purge is refused.
  assert.equal((await send({ type: "page.restore", id: page })).status, 200);
  const refused = await send({ type: "page.purge", id: page });
  assert.equal(refused.status, 400);
  assert.equal(exists(page), true);
  // Unknown page: restore is a 404, purge is a harmless replay.
  assert.equal((await send({ type: "page.restore", id: missing })).status, 404);
  assert.equal((await send({ type: "page.purge", id: missing })).status, 200);

  await send({ type: "page.delete", id: page });
  assert.equal((await send({ type: "page.restore", id: page })).status, 200);
  assert.equal((await send({ type: "page.restore", id: page })).status, 200);
  assert.deepEqual((await tree()).map((p) => p.id), [page]);

  await send({ type: "page.delete", id: page });
  assert.equal((await send({ type: "page.purge", id: page })).status, 200);
  assert.equal((await send({ type: "page.purge", id: page })).status, 200);
  assert.equal(exists(page), false);
  assert.deepEqual(await trash(), []);
});

test("PG-6: a page or row in the trash cannot be renamed, and its cells and links cannot be changed", async () => {
  const { send, create, db } = await signedIn();
  const page = await create("Trashed page", null);
  const [database, note, link, pair, a, b] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  for (const m of [
    { type: "database.create", id: database, parentId: null, title: "People" },
    { type: "property.create", id: note, databaseId: database, name: "Note", propertyType: "text" },
    { type: "relation.create", id: link, pairId: pair, databaseId: database, targetDatabaseId: database, name: "Knows" },
    { type: "row.create", id: a, databaseId: database, title: "Ann" },
    { type: "row.create", id: b, databaseId: database, title: "Ben" },
    { type: "cell.set", rowId: a, propertyId: note, value: "before" },
    { type: "relation.link", propertyId: link, rowId: a, targetRowId: b },
    { type: "page.delete", id: page },
    { type: "page.delete", id: a },
  ]) {
    assert.equal((await send(m)).status, 200, `${m.type} is accepted`);
  }

  for (const m of [
    { type: "page.rename", id: page, title: "Changed" },
    { type: "page.rename", id: a, title: "Changed" },
    { type: "cell.set", rowId: a, propertyId: note, value: "after" },
    { type: "relation.unlink", propertyId: link, rowId: a, targetRowId: b },
    { type: "relation.unlink", propertyId: pair, rowId: b, targetRowId: a },
  ]) {
    const response = await send(m);
    assert.equal(response.status, 400, `${m.type} on a trashed page is refused`);
    assert.match(((await response.json()) as { error: string }).error, /trash/);
  }

  const title = (id: string) => (db.prepare("select title from pages where id = ?").get(id) as { title: string }).title;
  assert.equal(title(page), "Trashed page");
  assert.equal(title(a), "Ann");
  assert.equal((db.prepare("select text_value from cell_values where row_id = ? and property_id = ?").get(a, note) as { text_value: string }).text_value, "before");
  assert.equal((await send({ type: "page.restore", id: a })).status, 200);
  assert.ok(db.prepare("select 1 from relations where row_id = ? and target_row_id = ?").get(a, b), "the link comes back with the restored row");
});

test("PG-6: deleting a database permanently also removes its rows that were trashed before it", async () => {
  const { send, create, trash, sleep, exists } = await signedIn();
  const folder = await create("Folder", null);
  for (const [root, parentId] of [["database", null], ["parent page", folder]] as const) {
    const [database, note, early, late] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const ok = async (m: Sent) => assert.equal((await send(m)).status, 200, `${root}: ${m.type}`);
    await ok({ type: "database.create", id: database, parentId, title: "Doomed" });
    await ok({ type: "property.create", id: note, databaseId: database, name: "Note", propertyType: "text" });
    for (const id of [early, late]) await ok({ type: "row.create", id, databaseId: database, title: "Row" });
    await ok({ type: "page.delete", id: early });
    await sleep();
    const doomed = parentId ?? database;
    await ok({ type: "page.delete", id: doomed });
    await ok({ type: "page.purge", id: doomed });
    assert.deepEqual([early, late, database].map(exists), [false, false, false], root);
    assert.deepEqual(await trash(), [], root);
    // CO-4: a create sent again does not bring the row back.
    await send({ type: "row.create", id: early, databaseId: database, title: "Row" });
    assert.equal(exists(early), false);
  }
});

test("PG-6: a row left in the trash without its database cannot be restored, only deleted", async () => {
  // Earlier versions could leave such rows behind.
  const { db, send, exists } = await signedIn();
  const row = uuidv7();
  db.prepare("insert into pages (id, parent_id, kind, title, deleted_at, created_at, updated_at) values (?, null, 'row', 'Orphan', '2026-01-01', '', '')").run(row);
  const refused = await send({ type: "page.restore", id: row });
  assert.equal(refused.status, 400);
  assert.match(((await refused.json()) as { error: string }).error, /^Its database was deleted permanently/);
  assert.equal((await send({ type: "page.purge", id: row })).status, 200);
  assert.equal(exists(row), false);
});

test("PG-6: the body of a page in the trash cannot be changed from a tab that still has it open; after a restore it can", async () => {
  const s = await openPage("trash-body@example.org");
  try {
    const tab = await s.open(s.cookie);
    typeParagraph(tab.document, "before");
    await until("the first text arrives", () => s.body().includes("before"));
    assert.equal((await s.send({ type: "page.delete", id: s.id })).status, 200);
    typeParagraph(tab.document, "in the trash");
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(s.body().includes("before") && !s.body().includes("in the trash"));
    assert.equal((await s.send({ type: "page.restore", id: s.id })).status, 200);
    const again = await s.open(s.cookie);
    typeParagraph(again.document, "restored");
    await until("text arrives after the restore", () => s.body().includes("restored"));
  } finally {
    s.close();
  }
});
