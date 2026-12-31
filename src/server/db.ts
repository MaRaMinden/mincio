import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type DB = Database.Database;

/** Text without case and accents: ä is a, ß is ss. */
export function sortKey(s: string): string {
  // NF-2: plain ASCII (most text) needs no normalizing.
  if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").toLocaleLowerCase();
}

/** Opens the single SQLite file that holds all of mincio's data; `readonly` (DS-3) neither creates nor changes it. */
export function openDatabase(dataDir: string, { readonly = false } = {}): DB {
  if (!readonly) mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "mincio.db"), { readonly });
  if (!readonly) db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  // DB-4: SQLite's lower() only folds ASCII; the team writes German, so "contains" folds the whole of Unicode.
  db.function("casefold", { deterministic: true }, (s: unknown) => (typeof s === "string" ? s.toLocaleLowerCase() : null));
  // DB-5, SE-1: the sort key of text: ignores case and accents (ä sorts as a, ß as ss); SE-1 also matches titles with it.
  db.function("sortkey", { deterministic: true }, (s: unknown) => (typeof s === "string" ? sortKey(s) : null));
  return db;
}
