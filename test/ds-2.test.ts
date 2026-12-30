import assert from "node:assert/strict";
import { copyFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/server/db.ts";
import { loadConfig } from "../src/server/config.ts";
import { assertKnownMigrations, migrate } from "../src/server/migrate.ts";
import { ROOT, tempDir } from "./helpers.ts";

function tempDirs() {
  return { data: tempDir("db"), migrations: tempDir("mig") };
}

test("DS-2: migrations run in order, once each", () => {
  const dirs = tempDirs();
  writeFileSync(join(dirs.migrations, "0002_b.sql"), "INSERT INTO t (v) VALUES ('second');");
  writeFileSync(join(dirs.migrations, "0001_a.sql"), "CREATE TABLE t (v TEXT);");
  const db = openDatabase(dirs.data);
  assert.deepEqual(migrate(db, dirs.migrations), ["0001_a.sql", "0002_b.sql"]);
  assert.deepEqual(migrate(db, dirs.migrations), []);
  assert.equal((db.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n, 1);
});

test("DS-2: a broken migration stops with an error naming the file and changes nothing", () => {
  const dirs = tempDirs();
  writeFileSync(join(dirs.migrations, "0001_ok.sql"), "CREATE TABLE t (v TEXT);");
  writeFileSync(join(dirs.migrations, "0002_broken.sql"), "CREATE TABLE u (v TEXT); THIS IS NOT SQL;");
  const db = openDatabase(dirs.data);
  assert.throws(() => migrate(db, dirs.migrations), /0002_broken\.sql/);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  assert.ok(tables.includes("t"));
  assert.ok(!tables.includes("u"), "the broken migration is rolled back");
});

function databaseWithFutureMigration() {
  const dirs = tempDirs();
  writeFileSync(join(dirs.migrations, "0001_a.sql"), "CREATE TABLE t (v TEXT);");
  const db = openDatabase(dirs.data);
  migrate(db, dirs.migrations);
  db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES ('0002_from_a_newer_release.sql', 'now')").run();
  return { db, dirs };
}

test("DS-2: a database with a migration this build does not know refuses to start, naming it", () => {
  const { db, dirs } = databaseWithFutureMigration();
  assert.throws(() => assertKnownMigrations(db, dirs.migrations), /0002_from_a_newer_release\.sql/);
  assert.throws(() => assertKnownMigrations(db, dirs.migrations), /MINCIO_ALLOW_UNKNOWN_MIGRATIONS/);
});

test("DS-2: MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1 lets it start anyway", () => {
  const { db, dirs } = databaseWithFutureMigration();
  assert.equal(loadConfig({ MINCIO_ALLOW_UNKNOWN_MIGRATIONS: "1" }).allowUnknownMigrations, true);
  assert.equal(loadConfig({}).allowUnknownMigrations, false);
  assert.doesNotThrow(() => assertKnownMigrations(db, dirs.migrations, true));
});

test("DS-2: a new database and a database whose migrations are all known start normally", () => {
  const dirs = tempDirs();
  writeFileSync(join(dirs.migrations, "0001_a.sql"), "CREATE TABLE t (v TEXT);");
  const db = openDatabase(dirs.data);
  assert.doesNotThrow(() => assertKnownMigrations(db, dirs.migrations)); // no schema_migrations table yet
  migrate(db, dirs.migrations);
  assert.doesNotThrow(() => assertKnownMigrations(db, dirs.migrations));
});

/** The statements that rebuild `table` as SQLite recommends: new table, copy, drop, rename. */
function rebuild(table: string, createNew: string, extra = "") {
  return `-- foreign_keys: off\n${createNew};\ninsert into ${table}_new select * from ${table};\ndrop table ${table};\nalter table ${table}_new rename to ${table};\n${extra}`;
}

/** A database with a parent table that a child table references. */
function referenced() {
  const dirs = tempDirs();
  writeFileSync(
    join(dirs.migrations, "0001_a.sql"),
    `create table parent (id text primary key, kind text check (kind in ('a')));
     create table child (id text primary key, parent_id text not null references parent (id));
     insert into parent values ('p', 'a');
     insert into child values ('c', 'p');`,
  );
  const db = openDatabase(dirs.data);
  migrate(db, dirs.migrations);
  return { db, dirs };
}

const NEW_PARENT = "create table parent_new (id text primary key, kind text check (kind in ('a', 'b')))";
const foreignKeys = (db: ReturnType<typeof openDatabase>) => db.pragma("foreign_keys", { simple: true });

test("DS-2: a migration marked foreign_keys: off rebuilds a referenced table and keeps data and references", () => {
  const { db, dirs } = referenced();
  writeFileSync(join(dirs.migrations, "0002_rebuild.sql"), rebuild("parent", NEW_PARENT));
  assert.deepEqual(migrate(db, dirs.migrations), ["0002_rebuild.sql"]);
  assert.deepEqual(db.prepare("select * from parent").all(), [{ id: "p", kind: "a" }]);
  assert.deepEqual(db.prepare("select * from child").all(), [{ id: "c", parent_id: "p" }]);
  db.prepare("insert into parent values ('q', 'b')").run();
  assert.throws(() => db.prepare("insert into child values ('d', 'missing')").run(), /FOREIGN KEY/);
  assert.equal(foreignKeys(db), 1, "foreign keys are on again after success");
});

test("DS-2: a marked migration that leaves a broken reference is rolled back completely", () => {
  const { db, dirs } = referenced();
  writeFileSync(join(dirs.migrations, "0002_broken.sql"), rebuild("parent", NEW_PARENT, "create table extra (v);\ndelete from parent;"));
  assert.throws(() => migrate(db, dirs.migrations), /0002_broken\.sql.*child/s);
  assert.deepEqual(db.prepare("select * from parent").all(), [{ id: "p", kind: "a" }]);
  assert.equal(db.prepare("select 1 from sqlite_master where name = 'extra'").get(), undefined);
  assert.equal(db.prepare("select 1 from schema_migrations where name = '0002_broken.sql'").get(), undefined);
  assert.equal(foreignKeys(db), 1, "foreign keys are on again after failure");
});

test("DS-2: foreign keys are on again after a marked migration that has an SQL error", () => {
  const { db, dirs } = referenced();
  writeFileSync(join(dirs.migrations, "0002_error.sql"), "-- foreign_keys: off\nTHIS IS NOT SQL;");
  assert.throws(() => migrate(db, dirs.migrations), /0002_error\.sql/);
  assert.equal(foreignKeys(db), 1);
});

test("DS-2: a migration without the marker runs with foreign keys on", () => {
  const { db, dirs } = referenced();
  writeFileSync(join(dirs.migrations, "0002_unmarked.sql"), "delete from parent;");
  assert.throws(() => migrate(db, dirs.migrations), /0002_unmarked\.sql.*FOREIGN KEY/s);
});

test("DS-2: the properties table and the cell values that reference it survive a rebuild", () => {
  const dirs = tempDirs();
  const real = join(ROOT, "migrations");
  for (const file of readdirSync(real)) copyFileSync(join(real, file), join(dirs.migrations, file));
  const db = openDatabase(dirs.data);
  migrate(db, dirs.migrations);
  db.exec(`insert into pages (id, kind, created_at, updated_at) values ('d', 'database', 'now', 'now');
    insert into pages (id, parent_id, kind, created_at, updated_at) values ('r', 'd', 'row', 'now', 'now');
    insert into properties (id, database_id, name, type, position) values ('n', 'd', 'Count', 'number', 0);
    insert into cell_values (row_id, property_id, number_value) values ('r', 'n', 7);`);
  const snapshot = () => ["properties", "cell_values"].map((t) => db.prepare(`select * from ${t}`).all());
  const before = snapshot();
  const create = db.prepare("select sql from sqlite_master where name = 'properties'").pluck().get() as string;
  writeFileSync(
    join(dirs.migrations, "9999_rebuild_properties.sql"),
    rebuild("properties", create.replace(/properties/, "properties_new"), "create index properties_database_idx on properties (database_id, position);"),
  );
  assert.deepEqual(migrate(db, dirs.migrations), ["9999_rebuild_properties.sql"]);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => db.prepare("delete from properties").run(), /FOREIGN KEY/, "cell values still reference the table");
});
