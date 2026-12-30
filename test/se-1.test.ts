import assert from "node:assert/strict";
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openDatabase, type DB } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";
import { applyMutation } from "../src/server/pages.ts";
import { searchHits } from "../src/server/read.ts";
import { ROOT, running, tempDir, type Running } from "./helpers.ts";

type Hit = { id: string; kind: string; title: string; parentTitle: string | null; snippet?: string };
type Result = { titles: Hit[]; text: Hit[] };

const ID = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const HANDBOOK = ID(1);
const RULES = ID(2);
const DESK = ID(3);
const SYNC = ID(4);
const CONTACTS = ID(5);
const JANA = ID(6);
const ARCHIVE = ID(7);
const ARCHIVE_CHILD = ID(8);
const UEBERGABE = ID(9);
const MUELLER = ID(10);
const LONG = ID(11);

let s: Running;
let userId: string;

function add(id: string, parentId: string | null, title: string, text = "") {
  applyMutation(s.db, { type: "page.create", id, parentId, title }, userId);
  s.db.prepare("update pages set plain_text = ? where id = ?").run(text, id);
}

before(async () => {
  s = await running();
  userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  add(HANDBOOK, null, "Lending station handbook", "How the station works.");
  add(RULES, null, "Lending rules", "Be kind.");
  add(DESK, null, "The new lending desk");
  add(SYNC, null, "Weekly team sync", "Feedback from the new lending station, and the plan for the next repair café.");
  applyMutation(s.db, { type: "database.create", id: CONTACTS, parentId: null, title: "Contacts" }, userId);
  applyMutation(s.db, { type: "row.create", id: JANA, databaseId: CONTACTS, title: "Jana Weber" }, userId);
  s.db.prepare("update pages set plain_text = ? where id = ?").run("Interested in a lending shelf for tools in the entrance area.", JANA);
  add(ARCHIVE, null, "Lending archive", "lending lending lending");
  add(ARCHIVE_CHILD, ARCHIVE, "Old notes", "lending history");
  applyMutation(s.db, { type: "page.delete", id: ARCHIVE }, userId);
  add(UEBERGABE, null, "Übergabe Werkstatt", "Die Übergabe der Schlüssel.");
  add(MUELLER, null, "Team", "Ansprechpartner ist Herr Müller aus der Werkstatt.");
  add(LONG, null, "Long page", `${"filler words go here ".repeat(60)}the zebra crossing is here ${"more filler text ".repeat(60)}`);
  for (let i = 0; i < 14; i++) add(ID(100 + i), null, `Bulk ${String(i).padStart(2, "0")} item`, "bulk bulk");
});

after(() => s.close());

async function search(q: string): Promise<Result> {
  const response = await fetch(`${s.origin}/api/search?q=${encodeURIComponent(q)}`, { headers: { cookie: s.cookie } });
  assert.equal(response.status, 200);
  return (await response.json()) as Result;
}

const ids = (hits: Hit[]) => hits.map((h) => h.id);

test("SE-1: a seeded set of pages returns the expected hits in the expected order, without trashed pages", async () => {
  const r = await search("lending");
  // Titles: those starting with the text first (by title), then the others.
  assert.deepEqual(ids(r.titles), [RULES, HANDBOOK, DESK]);
  // Text hits: best FTS5 match first, never a page already listed as a title.
  assert.deepEqual(ids(r.text), [JANA, SYNC]);
  assert.equal(r.text[0]!.kind, "row");
  assert.equal(r.text[0]!.parentTitle, "Contacts");
  const all = [...ids(r.titles), ...ids(r.text)];
  assert.ok(!all.includes(ARCHIVE) && !all.includes(ARCHIVE_CHILD), "trashed pages never appear");
});

test("SE-1: a page listed under titles is not repeated under text hits", async () => {
  const r = await search("lending");
  const titleIds = new Set(ids(r.titles));
  assert.ok(r.text.every((h) => !titleIds.has(h.id)));
  assert.ok(r.titles.length > 0 && r.text.length > 0);
});

test("SE-1: titles and text match ignoring case and accents", async () => {
  for (const q of ["über", "UBER", "Ubergabe"]) assert.deepEqual(ids((await search(q)).titles), [UEBERGABE], q);
  const r = await search("muller");
  assert.deepEqual(ids(r.text), [MUELLER]);
  assert.match(r.text[0]!.snippet ?? "", /Müller/);
});

test("SE-1: at most 10 title hits and 10 text hits", async () => {
  const titles = await search("bulk");
  assert.equal(titles.titles.length, 10);
  const text = await search("bulk item bulk");
  assert.ok(text.titles.length <= 10 && text.text.length <= 10);
  const onlyText = await search("filler");
  assert.equal(onlyText.titles.length, 0);
});

test("SE-1: a snippet has at most 200 characters and surrounds the match", async () => {
  const r = await search("zebra");
  assert.deepEqual(ids(r.text), [LONG]);
  const snippet = r.text[0]!.snippet ?? "";
  assert.ok(snippet.length <= 200, `snippet has ${snippet.length} characters`);
  assert.ok(snippet.includes("zebra"));
  assert.ok(snippet.startsWith("…"));
});

test("SE-1: an empty or blank query returns no hits", async () => {
  assert.deepEqual(await search(""), { titles: [], text: [] });
  assert.deepEqual(await search("   "), { titles: [], text: [] });
});

const MIGRATIONS = join(ROOT, "migrations");

/** A database as the previous release left it (migrations up to 0008), with a few pages. */
function beforeSearchMap(): DB {
  const old = tempDir("mig");
  for (const file of readdirSync(MIGRATIONS)) if (file < "0009") copyFileSync(join(MIGRATIONS, file), join(old, file));
  const db = openDatabase(tempDir("data"));
  migrate(db, old);
  const insert = db.prepare("insert into pages (id, kind, title, plain_text, deleted_at, created_at, updated_at) values (?, 'page', ?, ?, ?, 'now', 'now')");
  insert.run("a", "Alpha", "zebra crossing", null);
  insert.run("b", "Beta", "", null);
  insert.run("c", "Gamma", "trashed zebra", "now");
  // A gap in the rowids of pages, so they cannot stand in for the map's keys.
  insert.run("x", "Gone", "", null);
  insert.run("d", "Delta", "last one", null);
  db.prepare("delete from pages where id = 'x'").run();
  return db;
}

const index = (db: DB) => db.prepare("select id, title, plain_text from pages_fts order by id").all();
const found = (db: DB, q: string) => searchHits(db, q, 10).map((h) => h.id);
const inStep = (db: DB) => {
  assert.deepEqual(index(db), db.prepare("select id, title, plain_text from pages order by id").all());
  assert.deepEqual(
    db.prepare("select rowid as key, id from pages_fts order by rowid").all(),
    db.prepare("select id as key, page_id as id from pages_fts_map order by id").all(),
  );
};

test("SE-1: migrating a populated database keeps the search contents and keys them by the map", () => {
  const db = beforeSearchMap();
  const before = index(db);
  migrate(db, MIGRATIONS);
  assert.deepEqual(index(db), before);
  assert.deepEqual(found(db, "zebra"), ["a"]);
  inStep(db);
});

test("SE-1: the search index follows edits, renames, new pages and permanent deletes, also after VACUUM", () => {
  const db = beforeSearchMap();
  migrate(db, MIGRATIONS);
  db.exec("vacuum");
  db.prepare("update pages set plain_text = 'a giraffe' where id = 'a'").run();
  assert.deepEqual([found(db, "zebra"), found(db, "giraffe")], [[], ["a"]]);
  db.prepare("update pages set title = 'Okapi' where id = 'b'").run();
  assert.deepEqual([found(db, "beta"), found(db, "okapi")], [[], ["b"]]);
  db.prepare("delete from pages where id = 'a'").run();
  assert.deepEqual(found(db, "giraffe"), []);
  db.prepare("insert into pages (id, kind, title, created_at, updated_at) values ('e', 'page', 'Lemur', 'now', 'now')").run();
  assert.deepEqual(found(db, "lemur"), ["e"]);
  inStep(db);
});

test("SE-1: saving a page without a change of title or text leaves the search index untouched", () => {
  const db = beforeSearchMap();
  migrate(db, MIGRATIONS);
  const segments = () => db.prepare("select id, block from pages_fts_data order by id").all();
  const before = segments();
  db.prepare("update pages set title = title, plain_text = plain_text, doc = x'00', updated_at = 'later' where id = 'a'").run();
  assert.deepEqual(segments(), before);
});

test("SE-1: no trigger deletes from the search index by id, which would scan all of it", () => {
  const db = beforeSearchMap();
  migrate(db, MIGRATIONS);
  const triggers = db.prepare("select sql from sqlite_master where type = 'trigger' and tbl_name = 'pages'").pluck().all() as string[];
  assert.equal(triggers.length, 3);
  for (const sql of triggers) {
    for (const statement of sql.split(";").filter((s) => /delete\s+from\s+pages_fts\b/i.test(s))) assert.match(statement, /where\s+rowid\b/i);
  }
});
