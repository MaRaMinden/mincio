import Database from "better-sqlite3";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./db.ts";
import { pendingMigrations } from "./migrate.ts";

/** DS-1: 2026-12-16T10:30:05Z → "2026-12-16T10-30-05Z" (sorts by time, safe in file names). */
function stamp(now: Date): string {
  return now.toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
}

/** DS-1: a consistent copy of the live database (SQLite's online backup; safe in WAL mode while the app runs). */
export async function backupTo(db: DB, file: string): Promise<void> {
  mkdirSync(join(file, ".."), { recursive: true });
  await db.backup(file);
  // The copy inherits WAL mode; switch it to a plain journal so a backup is one self-contained file.
  const copy = new Database(file);
  try {
    copy.pragma("journal_mode = DELETE");
  } finally {
    copy.close();
  }
}

/** DS-1: writes `nightly-<time>.db` into `dir` and deletes all but the newest `keep` nightly files. */
export async function nightlyBackup(db: DB, dir: string, keep: number, now = new Date()): Promise<string> {
  const file = join(dir, `nightly-${stamp(now)}.db`);
  await backupTo(db, file);
  const nightly = readdirSync(dir).filter((f) => /^nightly-.+\.db$/.test(f)).sort();
  for (const old of nightly.slice(0, Math.max(0, nightly.length - Math.max(1, keep)))) rmSync(join(dir, old));
  return file;
}

/**
 * DS-1: when migrations are pending on a database that already has data, saves
 * `pre-migration-<time>-to-<last pending migration>.db` first and returns its path.
 * Returns null when nothing is pending or the database is new (nothing to lose).
 */
export async function snapshotBeforeMigrations(
  db: DB,
  migrationsDir: string,
  dir: string,
  now = new Date(),
): Promise<string | null> {
  const { pending, applied } = pendingMigrations(db, migrationsDir);
  if (!pending.length || !applied) return null;
  const target = pending[pending.length - 1].replace(/\.sql$/, "");
  const file = join(dir, `pre-migration-${stamp(now)}-to-${target}.db`);
  await backupTo(db, file);
  return file;
}

/** DS-1: runs a nightly backup at `hour` o'clock server time, every day. Logs failures instead of crashing. */
export function scheduleNightly(db: DB, dir: string, keep: number, hour = 3): { stop: () => void } {
  let timer: NodeJS.Timeout;
  const arm = () => {
    const next = new Date();
    next.setHours(hour, 0, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    timer = setTimeout(() => {
      nightlyBackup(db, dir, keep).then(
        (file) => console.log(`Nightly backup: ${file}`),
        (error) => console.error(`Nightly backup failed: ${(error as Error).message}`),
      ).finally(arm);
    }, next.getTime() - Date.now());
    timer.unref();
  };
  arm();
  return { stop: () => clearTimeout(timer) };
}
