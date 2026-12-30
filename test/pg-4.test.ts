import assert from "node:assert/strict";
import { test } from "node:test";
import { pageIdFromUrl } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { lookupTitles } from "../src/server/pages.ts";
import { queryPlan, setup, signedIn as baseSignedIn } from "./helpers.ts";

type Sent = { type: string; [key: string]: unknown };
type Hit = { id: string; kind: string; title: string; parentTitle: string | null };

async function signedIn() {
  const instance = await baseSignedIn("pg4@example.org", "Pat");
  const { cookie } = instance;
  const send = (m: Sent) =>
    instance.app.request("/api/mutations", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(m),
    });
  const create = async (title: string, parentId: string | null = null) => {
    const id = uuidv7();
    assert.equal((await send({ type: "page.create", id, parentId, title })).status, 200);
    return id;
  };
  const titles = async (q: string, exclude?: string) =>
    ((await (await instance.app.request(`/api/titles?q=${encodeURIComponent(q)}${exclude ? `&exclude=${exclude}` : ""}`, { headers: { cookie } })).json()) as { hits: Hit[] }).hits;
  const status = (id: string) => instance.app.request(`/api/pages/${id}`, { headers: { cookie } });
  return { ...instance, cookie, send, create, titles, status };
}

test("PG-4: title lookup lists at most 10 untrashed matches, prefix matches first", async () => {
  const { create, send, titles } = await signedIn();
  const team = await create("Team");
  await create("Repair café planning", team);
  await create("Planning repair");
  for (let i = 1; i <= 12; i++) await create(`Note ${String(i).padStart(2, "0")}`);
  const gone = await create("Plan trashed");
  assert.equal((await send({ type: "page.delete", id: gone })).status, 200);

  const plan = await titles("plan");
  assert.deepEqual(plan.map((h) => h.title), ["Planning repair", "Repair café planning"]);
  assert.equal(plan[1]!.parentTitle, "Team");
  assert.equal((await titles("note")).length, 10);
  assert.equal((await titles("")).length, 10);
  assert.equal((await titles("100%")).length, 0, "% is not a wildcard");
});

test("PG-4: page lookup returns a trashed page with the set root to restore, and 404 for a deleted one", async () => {
  const { create, send, status } = await signedIn();
  const parent = await create("Parent");
  const child = await create("Child", parent);
  const open = await (await status(child)).json();
  assert.equal(open.deletedAt, null);
  assert.equal(open.title, "Child");

  assert.equal((await send({ type: "page.delete", id: parent })).status, 200);
  const trashed = await (await status(child)).json();
  assert.equal(trashed.title, "Child");
  assert.notEqual(trashed.deletedAt, null);
  assert.equal(trashed.restoreId, parent);

  assert.equal((await send({ type: "page.purge", id: parent })).status, 200);
  assert.equal((await status(child)).status, 404);
  assert.equal((await status(uuidv7())).status, 404);
});

test("PG-4: pageIdFromUrl accepts only this origin's /p/<id> URLs", () => {
  const id = uuidv7();
  const origin = "http://localhost:3000";
  assert.equal(pageIdFromUrl(`${origin}/p/${id}`, origin), id);
  assert.equal(pageIdFromUrl(`/p/${id}`, origin), id);
  assert.equal(pageIdFromUrl(`  ${origin}/p/${id}  `, origin), id);
  assert.equal(pageIdFromUrl(`https://example.org/p/${id}`, origin), null);
  assert.equal(pageIdFromUrl(`${origin}/p/not-an-id`, origin), null);
  assert.equal(pageIdFromUrl(`${origin}/p/${id}/extra`, origin), null);
  assert.equal(pageIdFromUrl(`see ${origin}/p/${id}`, origin), null);
  assert.equal(pageIdFromUrl("hello", origin), null);
});

test("PG-4: /api/titles leaves out the page named in exclude", async () => {
  const { create, titles } = await signedIn();
  const a = await create("Page A");
  const b = await create("Page B");
  assert.deepEqual((await titles("pag")).map((h) => h.id).sort(), [a, b].sort());
  assert.deepEqual((await titles("pag", a)).map((h) => h.id), [b]);
  assert.deepEqual((await titles("", a)).map((h) => h.id), [b]);
});

test("PG-4: the recent pages a link picker offers are read from a covering index, already in order", () => {
  const { db } = setup();
  const plan = queryPlan(db, () => lookupTitles(db, ""), null);
  assert.match(plan, /SCAN p USING COVERING INDEX/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
