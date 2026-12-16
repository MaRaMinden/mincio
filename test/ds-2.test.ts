import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/server/db.ts";
import { loadConfig } from "../src/server/config.ts";
import { assertKnownMigrations, migrate } from "../src/server/migrate.ts";

function tempDirs() {
  return { data: mkdtempSync(join(tmpdir(), "mincio-db-")), migrations: mkdtempSync(join(tmpdir(), "mincio-mig-")) };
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
