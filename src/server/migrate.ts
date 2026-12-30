import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./db.ts";

/** The migration files not yet applied, in order, and whether any was applied before (the database has data). */
export function pendingMigrations(db: DB, dir: string): { pending: string[]; applied: boolean } {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  const applied = new Set(
    table ? (db.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name) : [],
  );
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  return { pending: files.filter((f) => !applied.has(f)), applied: applied.size > 0 };
}

/**
 * DS-2, REL-1: refuses to start on a database migrated by a newer version: `schema_migrations` names
 * a file this build does not have, so an older image would run against a schema it does not know.
 * `allowUnknown` (MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1) skips the check.
 */
export function assertKnownMigrations(db: DB, dir: string, allowUnknown = false): void {
  if (allowUnknown) return;
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!table) return;
  const known = new Set(readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)));
  const unknown = (db.prepare("SELECT name FROM schema_migrations ORDER BY name").all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => !known.has(name));
  if (unknown.length) {
    throw new Error(
      `The database has migrations this version of mincio does not know: ${unknown.join(", ")}. ` +
        `It was migrated by a newer version. Start that version again, or roll back by restoring a ` +
        `pre-migration snapshot from the backups folder (docs/deploy.md). ` +
        `Set MINCIO_ALLOW_UNKNOWN_MIGRATIONS=1 to start anyway.`,
    );
  }
}

/**
 * DS-2: runs numbered .sql files from `dir` in order, each in its own
 * transaction, and records them in `schema_migrations`. A failing file
 * stops startup with an error that names the file.
 *
 * A file with the line `-- foreign_keys: off` runs with foreign keys off, which rebuilding a
 * referenced table needs; it is rolled back if it leaves a broken reference behind.
 */
export function migrate(db: DB, dir: string): string[] {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const applied = new Set(
    (db.prepare("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name),
  );
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8");
    const foreignKeysOff = /^-- foreign_keys: off\s*$/m.test(sql);
    try {
      // The pragma does nothing inside a transaction, so it is set before BEGIN.
      if (foreignKeysOff) db.pragma("foreign_keys = OFF");
      db.transaction(() => {
        db.exec(sql);
        if (foreignKeysOff) {
          const broken = db.pragma("foreign_key_check") as { table: string; parent: string }[];
          if (broken.length) {
            throw new Error(`${broken.length} broken references, the first from ${broken[0]!.table} to ${broken[0]!.parent}`);
          }
        }
        db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
          file,
          new Date().toISOString(),
        );
      })();
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
    } finally {
      if (foreignKeysOff) db.pragma("foreign_keys = ON");
    }
    ran.push(file);
  }
  return ran;
}
