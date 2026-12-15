import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";

function tempDirs() {
  return { data: mkdtempSync(join(tmpdir(), "suction-db-")), migrations: mkdtempSync(join(tmpdir(), "suction-mig-")) };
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
