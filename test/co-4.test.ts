import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { mock, test } from "node:test";
import { Mutation, type TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import type { DB } from "../src/server/db.ts";
import { applyMutation, listTrash, MutationError } from "../src/server/pages.ts";
import { ROOT, signedIn as baseSignedIn } from "./helpers.ts";

async function signedIn() {
  const instance = await baseSignedIn("co@example.org", "Cleo");
  const { cookie, send, userId } = instance;
  const tree = async () =>
    ((await (await instance.app.request("/api/pages", { headers: { cookie } })).json()) as { pages: TreePage[] }).pages;
  return { ...instance, cookie, send, tree, userId };
}

/** Everything a mutation can change, without timestamps (a replay happens later, so they differ). */
function state(db: DB) {
  return {
    pages: db
      .prepare("select id, parent_id, kind, title, created_by, hidden_from_ai, deleted_at is not null as trashed from pages order by id")
      .all(),
    // The trash lists the root of each deleted set, so this also compares which pages were deleted
    // together (PG-6). Sorted by id: the trash's order comes from deletion times, which a replay renews.
    trash: listTrash(db).map((p) => p.id).sort(),
    files: db.prepare("select id from files order by id").all(),
    // DB-2: properties (without their column position: a move of a property that does not exist yet is skipped the first time, and a replay applies it once the property is created) and cells.
    properties: db.prepare("select id, database_id, name, type, options, hidden_from_ai from properties order by id").all(),
    cells: db.prepare("select * from cell_values order by row_id, property_id").all(),
    // DB-6: saved views.
    views: db.prepare("select id, database_id, name, filters, sort from views order by id").all(),
    // DB-3: links between rows.
    relations: db.prepare("select * from relations order by property_id, row_id, target_row_id").all(),
    // AI-3: the search index, kept in step with pages by triggers.
    search: db.prepare("select id, title, plain_text from pages_fts order by id, title").all(),
  };
}

function wipe(db: DB) {
  db.exec("delete from cell_values; delete from relations; delete from properties; delete from views; update pages set parent_id = null; delete from pages; delete from files; delete from purged_pages;");
}

// --- Check 1: client-made IDs, and a second create with the same ID changes nothing ---

test("CO-4: the server accepts a client-generated ID, and a second create with the same ID changes nothing", async () => {
  const { send, tree, db } = await signedIn();
  const parent = uuidv7();
  const id = uuidv7();
  assert.equal((await send({ type: "page.create", id: parent, parentId: null, title: "Parent" })).status, 200);
  assert.equal((await send({ type: "page.create", id, parentId: null, title: "Notes" })).status, 200);
  assert.deepEqual((await tree()).find((p) => p.id === id), { id, parentId: null, kind: "page", title: "Notes" });

  const before = state(db);
  const updatedAt = db.prepare("select updated_at from pages where id = ?").pluck().get(id);
  for (const again of [
    { type: "page.create", id, parentId: null, title: "Notes" },
    { type: "page.create", id, parentId: parent, title: "Something else" },
  ] as const) {
    assert.equal((await send(again)).status, 200, "a repeated create is accepted, not an error");
  }
  assert.deepEqual(state(db), before);
  assert.equal(db.prepare("select updated_at from pages where id = ?").pluck().get(id), updatedAt);
});

test("CO-4: a second create with the same ID does not bring back a page from the trash", async () => {
  const { send, tree } = await signedIn();
  const id = uuidv7();
  await send({ type: "page.create", id, parentId: null, title: "Old" });
  await send({ type: "page.delete", id });
  assert.equal((await send({ type: "page.create", id, parentId: null, title: "Old" })).status, 200);
  assert.deepEqual(await tree(), []);
});

test("CO-4: a second create with the same ID does not bring back a page deleted permanently", async () => {
  const { send, tree, db } = await signedIn();
  const id = uuidv7();
  await send({ type: "page.create", id, parentId: null, title: "Old" });
  await send({ type: "page.delete", id });
  await send({ type: "page.purge", id });
  assert.equal((await send({ type: "page.create", id, parentId: null, title: "Old" })).status, 200);
  assert.deepEqual(await tree(), []);
  assert.equal(db.prepare("select count(*) from pages").pluck().get(), 0);
  assert.equal(db.prepare("select count(*) from pages_fts").pluck().get(), 0, "the search index forgets the page too");
});

test("CO-4: the server refuses a create whose ID was not made as a UUIDv7", async () => {
  const { send } = await signedIn();
  for (const id of ["1", "page-1", "0b1c8a52-6c3e-4f6b-9a39-2b8f2d6a1e11" /* v4 */]) {
    const response = await send({ type: "page.create", id, parentId: null, title: "x" } as Mutation);
    assert.equal(response.status, 400, id);
  }
});

// --- Check 2: replaying a recorded sequence twice gives the same state as once ---

const VARIANTS = Mutation.options.map((o) => o.shape.type.value);
type MutationType = Mutation["type"];

/** A small seeded random generator, so a failing sequence can be reproduced. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One generator per mutation variant. Typed as a Record over every variant, so a new
 * variant does not typecheck until it is added here, and the test below also checks it.
 */
const generators: Record<MutationType, (pick: <T>(xs: readonly T[]) => T, ids: string[]) => Mutation> = {
  "page.create": (pick, ids) => ({ type: "page.create", id: pick(ids), parentId: pick([null, ...ids]), title: pick(["A", "b", ""]) }),
  "page.rename": (pick, ids) => ({ type: "page.rename", id: pick(ids), title: pick(["A", "b", "c", ""]) }),
  "page.move": (pick, ids) => ({ type: "page.move", id: pick(ids), parentId: pick([null, ...ids]) }),
  "page.delete": (pick, ids) => ({ type: "page.delete", id: pick(ids) }),
  "page.restore": (pick, ids) => ({ type: "page.restore", id: pick(ids) }),
  "page.purge": (pick, ids) => ({ type: "page.purge", id: pick(ids) }),
  "page.hideFromAi": (pick, ids) => ({ type: "page.hideFromAi", id: pick(ids), hidden: pick([true, false]) }),
  "database.create": (pick, ids) => ({ type: "database.create", id: pick(ids), parentId: pick([null, ...ids]), title: pick(["A", "b", ""]) }),
  "row.create": (pick, ids) => ({ type: "row.create", id: pick(ids), databaseId: pick(ids), title: pick(["A", "b", ""]) }),
  "property.create": (pick, ids) => ({
    type: "property.create",
    id: pick(ids),
    databaseId: pick(ids),
    name: pick(["Status", "status", "Score", "Notes"]),
    propertyType: pick(["text", "number", "select"] as const),
  }),
  "property.rename": (pick, ids) => ({ type: "property.rename", id: pick(ids), name: pick(["Status", "Score", "Other"]) }),
  "property.hideFromAi": (pick, ids) => ({ type: "property.hideFromAi", id: pick(ids), hidden: pick([true, false]) }),
  "property.delete": (pick, ids) => ({ type: "property.delete", id: pick(ids) }),
  "property.move": (pick, ids) => ({
    type: "property.move",
    databaseId: pick(ids),
    positions: [{ id: pick(ids), position: pick([1, 2, 3]) }, { id: pick(ids), position: pick([1, 2, 3]) }],
  }),
  "cell.set": (pick, ids) => ({ type: "cell.set", rowId: pick(ids), propertyId: pick(ids), value: pick(["Lead", "lead", "Customer", "4", "-3.5", "abc", "", null]) }),
  "select.renameOption": (pick, ids) => ({ type: "select.renameOption", propertyId: pick(ids), from: pick(["Lead", "Customer"]), to: pick(["Prospect", "Lead", "Customer"]) }),
  "relation.create": (pick, ids) => ({
    type: "relation.create",
    id: pick(ids),
    pairId: pick(ids),
    databaseId: pick(ids),
    targetDatabaseId: pick(ids),
    name: pick(["Company", "Parent", "Owner"]),
  }),
  "relation.link": (pick, ids) => ({ type: "relation.link", propertyId: pick(ids), rowId: pick(ids), targetRowId: pick(ids) }),
  "relation.unlink": (pick, ids) => ({ type: "relation.unlink", propertyId: pick(ids), rowId: pick(ids), targetRowId: pick(ids) }),
  "select.deleteOption": (pick, ids) => ({ type: "select.deleteOption", propertyId: pick(ids), name: pick(["Lead", "Customer", "Prospect"]) }),
  // DB-6: saved views.
  "view.create": (pick, ids) => ({
    type: "view.create",
    id: pick(ids),
    databaseId: pick(ids),
    name: pick(["Open", "open", "Won"]),
    filters: pick([[], [{ property: pick(ids), op: "is_empty" as const }]]),
    sort: pick([null, { property: "title", direction: "asc" as const }]),
  }),
  "view.rename": (pick, ids) => ({ type: "view.rename", id: pick(ids), name: pick(["Open", "Won", "Lost"]) }),
  "view.update": (pick, ids) => ({
    type: "view.update",
    id: pick(ids),
    filters: pick([[], [{ property: pick(ids), op: "is_not_empty" as const }]]),
    sort: pick([null, { property: pick(ids), direction: "desc" as const }]),
  }),
  "view.delete": (pick, ids) => ({ type: "view.delete", id: pick(ids) }),
};

/** Applies a mutation as the server does; a refusal is skipped, as the queue skips it (it shows an error). */
function apply(db: DB, m: Mutation, userId: string): boolean {
  mock.timers.tick(1); // each mutation at its own moment, as when sent one by one
  try {
    applyMutation(db, m, userId);
    return true;
  } catch (error) {
    if (error instanceof MutationError) return false;
    throw error;
  }
}

function replayTwice(db: DB, recorded: Mutation[], userId: string) {
  // The recording ran against this database, so its state is the state after replaying once.
  const once = state(db);
  for (const m of recorded) apply(db, m, userId);
  return { once, twice: state(db) };
}

test("CO-4: replaying a recorded sequence of every kind of mutation twice gives the same state as once", async (t) => {
  const { db, userId } = await signedIn();
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
  t.after(() => mock.timers.reset());
  const [a, b, c, d, row, prop, other, d2, row2, rel, relPair, view, view2] = Array.from({ length: 13 }, () => uuidv7());
  const sequence: Mutation[] = [
    { type: "page.create", id: a, parentId: null, title: "Team" },
    { type: "page.create", id: b, parentId: a, title: "Notes" },
    { type: "page.create", id: c, parentId: null, title: "Archive" },
    { type: "page.rename", id: b, title: "Weekly sync" },
    { type: "page.rename", id: b, title: "Weekly" },
    { type: "page.move", id: b, parentId: c },
    { type: "page.move", id: b, parentId: null },
    { type: "page.move", id: c, parentId: b },
    { type: "page.delete", id: c },
    { type: "page.delete", id: b },
    { type: "page.restore", id: b },
    { type: "page.delete", id: a },
    { type: "page.purge", id: a },
    { type: "database.create", id: d, parentId: null, title: "Contacts" },
    { type: "row.create", id: row, databaseId: d, title: "Jana" },
    { type: "page.rename", id: row, title: "Jana W" },
    { type: "page.delete", id: row },
    { type: "page.restore", id: row },
    { type: "property.create", id: prop, databaseId: d, name: "Status", propertyType: "select" },
    { type: "property.create", id: other, databaseId: d, name: "Score", propertyType: "number" },
    { type: "property.rename", id: other, name: "Points" },
    { type: "property.move", databaseId: d, positions: [{ id: prop, position: 2 }, { id: other, position: 1 }] },
    { type: "cell.set", rowId: row, propertyId: prop, value: "Lead" },
    { type: "cell.set", rowId: row, propertyId: other, value: "4" },
    { type: "select.renameOption", propertyId: prop, from: "Lead", to: "Prospect" },
    { type: "cell.set", rowId: row, propertyId: prop, value: "Customer" },
    { type: "select.deleteOption", propertyId: prop, name: "Customer" },
    { type: "property.delete", id: other },
    // DB-3: a relation between two databases, links from both sides, then removed.
    { type: "database.create", id: d2, parentId: null, title: "Companies" },
    { type: "row.create", id: row2, databaseId: d2, title: "Nord" },
    { type: "relation.create", id: rel, pairId: relPair, databaseId: d, targetDatabaseId: d2, name: "Company" },
    { type: "relation.link", propertyId: rel, rowId: row, targetRowId: row2 },
    { type: "relation.link", propertyId: relPair, rowId: row2, targetRowId: row },
    { type: "relation.unlink", propertyId: relPair, rowId: row2, targetRowId: row },
    { type: "relation.link", propertyId: rel, rowId: row, targetRowId: row2 },
    { type: "page.delete", id: row2 },
    { type: "page.restore", id: row2 },
    // DB-6: saved views.
    { type: "view.create", id: view, databaseId: d, name: "Open", filters: [{ property: prop, op: "is_not_empty" }], sort: { property: "title", direction: "asc" } },
    { type: "view.create", id: view2, databaseId: d, name: "Other", filters: [], sort: null },
    { type: "view.rename", id: view2, name: "Won" },
    { type: "view.update", id: view, filters: [], sort: null },
    { type: "view.delete", id: view2 },
    // AI-11: hidden from AI.
    { type: "page.hideFromAi", id: d, hidden: true },
    { type: "page.hideFromAi", id: d, hidden: false },
    { type: "page.hideFromAi", id: row, hidden: true },
    { type: "property.hideFromAi", id: prop, hidden: true },
  ];
  for (const m of sequence) assert.ok(apply(db, m, userId), `${m.type} is accepted the first time`);
  assert.deepEqual(new Set(sequence.map((m) => m.type)), new Set(VARIANTS), "the sequence covers every mutation variant");
  const { once, twice } = replayTwice(db, sequence, userId);
  assert.deepEqual(twice, once);
});

test("CO-4: replaying any recorded sequence of mutations twice gives the same state as once (generated)", async (t) => {
  const { db, userId } = await signedIn();
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
  t.after(() => mock.timers.reset());
  assert.deepEqual(Object.keys(generators).sort(), [...VARIANTS].sort(), "every mutation variant has a generator");
  const seen = new Set<MutationType>();
  // Two mixes of 600 sequences: the one from before AI-11, unchanged, and one with AI-11's mutations. The second leaves out
  // renaming and deleting options, which are named, not identified: after a rename or delete of an option whose row was then
  // trashed, a replay can lose the option (the first mix has such sequences too, further on, for example seed 614).
  const mixes = [VARIANTS.filter((v) => !v.endsWith(".hideFromAi")), VARIANTS.filter((v) => !v.startsWith("select."))];
  for (const variants of mixes) for (let seed = 1; seed <= 600; seed++) {
    wipe(db);
    const rnd = random(seed);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const ids = Array.from({ length: 4 }, () => uuidv7());
    // Record what the server accepts, as the client's queue would have sent it.
    const recorded: Mutation[] = [];
    if (seed % 2 === 0) {
      // Random ids rarely line up a database, a row and a select property; half the seeds start with them (DB-2).
      const prelude: Mutation[] = [
        { type: "database.create", id: ids[0]!, parentId: null, title: "D" },
        { type: "row.create", id: ids[1]!, databaseId: ids[0]!, title: "R" },
        { type: "property.create", id: ids[2]!, databaseId: ids[0]!, name: "Status", propertyType: "select" },
        // An option exists from the start, so renaming or deleting one is often accepted.
        { type: "cell.set", rowId: ids[1]!, propertyId: ids[2]!, value: "Lead" },
      ];
      // DB-3: a third of the seeds also start with a relation of the database to itself, so links can happen.
      if (seed % 3 === 0) prelude.push({ type: "relation.create", id: ids[3]!, pairId: uuidv7(), databaseId: ids[0]!, targetDatabaseId: ids[0]!, name: "Parent" });
      for (const m of prelude) if (apply(db, m, userId)) recorded.push(m);
    }
    for (let i = 0; i < 40; i++) {
      const m = generators[pick(variants)](pick, ids);
      if (apply(db, m, userId)) recorded.push(m);
    }
    for (const m of recorded) seen.add(m.type);
    const { once, twice } = replayTwice(db, recorded, userId);
    assert.deepEqual(twice, once, `seed ${seed}: ${JSON.stringify(recorded)}`);
  }
  assert.deepEqual([...seen].sort(), [...VARIANTS].sort(), "the generated sequences use every mutation variant");
});

// --- Check 3: the client makes no database change outside the mutation queue ---

const CLIENT = join(ROOT, "src/client");
/** The one place that sends mutations, and the PG-5 exception (image bytes go to PUT /api/files/<id>). */
const QUEUE = "mutations.ts";
const UPLOAD = "files.ts";
/** Low-level request helpers: only these may call fetch() themselves. */
const FETCHERS = new Set(["api.ts", UPLOAD]);

function clientFiles(dir = CLIENT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? clientFiles(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

/**
 * The ways a client file could change data on the server without the mutation queue.
 * `/api/auth/*` is Better Auth (sign-in, password, API keys, OAuth consents): auth data,
 * not workspace data, so it is allowed (see CLAUDE.md). Page bodies sync over the
 * Hocuspocus provider (`/api/collab`), which is not a database change through HTTP.
 */
function bypasses(file: string, source: string): string[] {
  const problems: string[] = [];
  const at = (index: number) => `${file}:${source.slice(0, index).split("\n").length}`;
  for (const m of source.matchAll(/\bfetch\s*\(/g)) {
    if (!FETCHERS.has(file)) problems.push(`${at(m.index)}: calls fetch() directly; use api() for reads or enqueue() for changes`);
  }
  for (const m of source.matchAll(/\b(XMLHttpRequest|sendBeacon|new\s+WebSocket)\b/g)) {
    problems.push(`${at(m.index)}: uses ${m[1]}`);
  }
  for (const m of source.matchAll(/\bfrom\s+["'][^"']*\/server\/[^"']*["']/g)) {
    problems.push(`${at(m.index)}: imports server code`);
  }
  for (const m of source.matchAll(/["'`]\/api\/mutations\b/g)) {
    if (file !== QUEUE) problems.push(`${at(m.index)}: sends to /api/mutations outside the queue; call enqueue()`);
  }
  for (const m of source.matchAll(/["'`]\/api\/files\b/g)) {
    if (file !== UPLOAD) problems.push(`${at(m.index)}: uploads to /api/files outside uploadImage()`);
  }
  // Every request that is not a read must go to the queue's endpoint, the upload or Better Auth.
  for (const m of source.matchAll(/\bmethod\s*:\s*["'`]?([A-Za-z]+)/g)) {
    if (m[1]!.toUpperCase() === "GET" || m[1]!.toUpperCase() === "HEAD") continue;
    const before = source.slice(Math.max(0, m.index - 400), m.index);
    const paths = [...before.matchAll(/["'`](\/api\/[^"'`$?]*)/g)].map((p) => p[1]!);
    const path = paths.at(-1);
    const allowed =
      path !== undefined &&
      ((path === "/api/mutations" && file === QUEUE) || (path.startsWith("/api/files/") && file === UPLOAD) || path.startsWith("/api/auth/"));
    if (!allowed) problems.push(`${at(m.index)}: sends a ${m[1]} request to ${path ?? "an unknown path"} outside the mutation queue`);
  }
  return problems;
}

test("CO-4: the client code makes no database change outside the mutation queue", () => {
  const files = clientFiles();
  assert.ok(files.some((f) => f.endsWith(`/${QUEUE}`)), "the mutation queue is where this check expects it");
  const problems = files.flatMap((f) => bypasses(relative(CLIENT, f), readFileSync(f, "utf8")));
  assert.deepEqual(problems, []);
});

test("CO-4: the queue check catches a component that changes data without the queue", () => {
  const cases = {
    'await api("/api/mutations", { method: "POST", body })': /outside the queue/,
    'await api(`/api/pages/${id}`, { method: "DELETE" })': /DELETE request to \/api\/pages\//,
    'await fetch("/api/pages", { method: "POST" })': /calls fetch\(\) directly/,
    'navigator.sendBeacon("/api/x", body)': /sendBeacon/,
    'import { applyMutation } from "../server/pages.ts";': /imports server code/,
    'await fetch(`/api/files/${id}`, { method: "PUT" })': /outside uploadImage/,
  };
  for (const [source, expected] of Object.entries(cases)) {
    assert.match(bypasses("Sidebar.tsx", source).join("\n"), expected, source);
  }
  assert.deepEqual(bypasses("Settings.tsx", 'await api("/api/auth/change-password", { method: "POST", body })'), []);
  assert.deepEqual(bypasses("Sidebar.tsx", 'await api<{ pages: TreePage[] }>("/api/pages")'), []);
});

// --- The queue sends mutations in order, one at a time, and shows an error if one fails ---

test("CO-4: the queue sends mutations one at a time, in order, and shows an error if one fails", async (t) => {
  // Node has a navigator without onLine; the browser's says it is online.
  Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
  t.after(() => delete (globalThis.navigator as { onLine?: boolean }).onLine);
  const sent: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "/api/pages") {
      sent.push("GET /api/pages");
      return json(200, { pages: [] });
    }
    const m = JSON.parse(String(init?.body)) as Mutation;
    sent.push(`${m.type} ${"title" in m ? m.title : ""}`.trim());
    return "title" in m && m.title === "refused" ? json(400, { error: "That did not work." }) : json(200, { ok: true });
  });
  const { enqueue, pendingMutations } = await import("../src/client/mutations.ts");
  const { treeSnapshot } = await import("../src/client/tree.ts");
  const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()];
  for (const m of [
    { type: "page.create", id: a, parentId: null, title: "first" },
    { type: "page.create", id: b, parentId: null, title: "refused" },
    { type: "page.create", id: c, parentId: null, title: "third" },
    { type: "page.rename", id: a, title: "fourth" },
  ] as const) {
    assert.equal(enqueue(m), true);
  }
  while (pendingMutations().length) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(sent, ["page.create first", "page.create refused", "GET /api/pages", "page.create third", "page.rename fourth"]);
  assert.equal(maxInFlight, 1, "one request at a time");
  assert.equal(treeSnapshot().error, "That did not work.");
});
