import assert from "node:assert/strict";
import { test } from "node:test";
import { compareTitles, displayTitle, moveTargets, type Mutation, type TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

async function signedIn() {
  const instance = setup();
  const password = await addUser(instance.auth, "pg@example.org", "Pat");
  const cookie = sessionCookie(await signIn(instance.app, "pg@example.org", password));
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const tree = async () =>
    ((await (await instance.app.request("/api/pages", { headers: { cookie } })).json()) as { pages: TreePage[] }).pages;
  return { ...instance, cookie, send, tree };
}

test("PG-1: pages sort alphabetically, ignoring case, and an empty title shows as Untitled", () => {
  const pages = ["beta", "Alpha", "gamma", ""].map((title) => ({ id: uuidv7(), title }));
  assert.deepEqual(pages.sort(compareTitles).map((p) => displayTitle(p.title)), ["Alpha", "beta", "gamma", "Untitled"]);
});

test("PG-1: created, renamed and moved pages show in the tree; deleted pages and rows do not", async () => {
  const { send, tree, db } = await signedIn();
  const parent = uuidv7();
  const child = uuidv7();
  assert.equal((await send({ type: "page.create", id: parent, parentId: null, title: "Team" })).status, 200);
  assert.equal((await send({ type: "page.create", id: child, parentId: null, title: "Notes" })).status, 200);
  await send({ type: "page.rename", id: child, title: "Weekly sync" });
  await send({ type: "page.move", id: child, parentId: parent });
  db.prepare(
    "insert into pages (id, parent_id, kind, title, created_at, updated_at) values (?, ?, 'row', 'A row', '', '')",
  ).run(uuidv7(), parent);
  assert.deepEqual(
    (await tree()).map((p) => [p.title, p.parentId]),
    [["Team", null], ["Weekly sync", parent]],
  );
  await send({ type: "page.delete", id: parent });
  assert.deepEqual(await tree(), []);
});

test("PG-1: the server refuses to move a page under itself or one of its sub-pages", async () => {
  const { send } = await signedIn();
  const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()];
  await send({ type: "page.create", id: a, parentId: null, title: "A" });
  await send({ type: "page.create", id: b, parentId: a, title: "B" });
  await send({ type: "page.create", id: c, parentId: b, title: "C" });
  for (const target of [a, b, c]) {
    const response = await send({ type: "page.move", id: a, parentId: target });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /under itself or one of its sub-pages/);
  }
});

test("PG-1: the Move to… targets leave out the page itself, its sub-pages, databases and rows", () => {
  const [a, b, c, d, db] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const pages: TreePage[] = [
    { id: a, parentId: null, kind: "page", title: "A" },
    { id: b, parentId: a, kind: "page", title: "B" },
    { id: c, parentId: b, kind: "page", title: "C" },
    { id: d, parentId: null, kind: "page", title: "D" },
    { id: db, parentId: d, kind: "database", title: "Contacts" },
  ];
  assert.deepEqual(moveTargets(pages, a).map((p) => p.title), ["D"]);
  assert.deepEqual(moveTargets(pages, c).map((p) => p.title), ["A", "B", "D"]);
});

test("PG-1: a tree change sends a change event to open streams", async () => {
  const { app, cookie, send } = await signedIn();
  const controller = new AbortController();
  const response = await app.request("/api/events", { headers: { cookie }, signal: controller.signal });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  while (!received.includes("event: ready")) received += (await reader.read()).value;
  await send({ type: "page.create", id: uuidv7(), parentId: null, title: "New" });
  while (!received.includes("event: change")) received += (await reader.read()).value;
  assert.match(received, /data: \{"type":"tree"\}/);
  controller.abort();
  await reader.cancel().catch(() => {});
});
