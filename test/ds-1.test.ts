import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { backupTo, nightlyBackup, snapshotBeforeMigrations } from "../src/server/backup.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";

const ROOT = join(import.meta.dirname, "..");
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), `mincio-${prefix}-`));

function dbWithData() {
  const dataDir = tmp("data");
  const db = openDatabase(dataDir);
  db.exec("CREATE TABLE t (v TEXT)");
  db.prepare("INSERT INTO t (v) VALUES (?)").run("hello");
  return { dataDir, db };
}

function rows(file: string): string[] {
  const copy = new Database(file, { readonly: true });
  try {
    return (copy.prepare("SELECT v FROM t ORDER BY v").all() as { v: string }[]).map((r) => r.v);
  } finally {
    copy.close();
  }
}

test("DS-1: a backup opens and holds the data, including writes still in the WAL", async () => {
  const { dataDir, db } = dbWithData();
  // Never checkpointed: the newest write lives only in mincio.db-wal.
  db.prepare("INSERT INTO t (v) VALUES (?)").run("in the wal");
  assert.ok(existsSync(join(dataDir, "mincio.db-wal")));
  const file = join(tmp("out"), "copy.db");
  await backupTo(db, file);
  assert.deepEqual(rows(file), ["hello", "in the wal"]);
  const copy = new Database(file, { readonly: true });
  assert.equal((copy.pragma("integrity_check", { simple: true }) as string), "ok");
  copy.close();
});

test("DS-1: cli backup <file> writes a backup", async () => {
  const { dataDir, db } = dbWithData();
  const file = join(tmp("out"), "cli.db");
  await promisify(execFile)(process.execPath, [join(ROOT, "src/server/cli.ts"), "backup", file], {
    env: { ...process.env, DATA_DIR: dataDir },
  });
  assert.deepEqual(rows(file), ["hello"]);
  db.close();
});

test("DS-1: nightly backups keep only the newest N", async () => {
  const { db } = dbWithData();
  const dir = tmp("backups");
  writeFileSync(join(dir, "pre-migration-2026-01-01T00-00-00Z-to-0001_a.db"), "");
  for (let day = 1; day <= 5; day++) {
    await nightlyBackup(db, dir, 3, new Date(Date.UTC(2026, 11, day, 3)));
  }
  assert.deepEqual(readdirSync(dir).sort(), [
    "nightly-2026-12-03T03-00-00Z.db",
    "nightly-2026-12-04T03-00-00Z.db",
    "nightly-2026-12-05T03-00-00Z.db",
    "pre-migration-2026-01-01T00-00-00Z-to-0001_a.db",
  ]);
  assert.deepEqual(rows(join(dir, "nightly-2026-12-05T03-00-00Z.db")), ["hello"]);
});

function migrationsDir() {
  const dir = tmp("mig");
  writeFileSync(join(dir, "0001_a.sql"), "CREATE TABLE t (v TEXT);");
  return dir;
}

test("DS-1: a snapshot is taken before pending migrations, named with the time and the target migration", async () => {
  const dataDir = tmp("data");
  const migrations = migrationsDir();
  const db = openDatabase(dataDir);
  migrate(db, migrations);
  db.prepare("INSERT INTO t (v) VALUES (?)").run("before");
  writeFileSync(join(migrations, "0002_b.sql"), "INSERT INTO t (v) VALUES ('after');");
  writeFileSync(join(migrations, "0003_c.sql"), "SELECT 1;");
  const dir = tmp("backups");
  const file = await snapshotBeforeMigrations(db, migrations, dir, new Date(Date.UTC(2026, 11, 16, 10, 30, 5)));
  assert.equal(file, join(dir, "pre-migration-2026-12-16T10-30-05Z-to-0003_c.db"));
  migrate(db, migrations);
  assert.deepEqual(rows(file!), ["before"], "the snapshot holds the data from before the migrations");
  assert.deepEqual(readdirSync(dir), [basename(file!)]);
});

test("DS-1: no snapshot when no migrations are pending", async () => {
  const dataDir = tmp("data");
  const migrations = migrationsDir();
  const db = openDatabase(dataDir);
  migrate(db, migrations);
  const dir = tmp("backups");
  assert.equal(await snapshotBeforeMigrations(db, migrations, dir), null);
  assert.deepEqual(readdirSync(dir), []);
});

test("DS-1: no snapshot of a fresh database with no applied migrations", async () => {
  const db = openDatabase(tmp("data"));
  const dir = join(tmp("backups"), "never-made");
  assert.equal(await snapshotBeforeMigrations(db, migrationsDir(), dir), null);
  assert.ok(!existsSync(dir));
});
