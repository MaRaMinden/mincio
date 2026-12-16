import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type DB = Database.Database;

/** Opens the single SQLite file that holds all of suction's data. */
export function openDatabase(dataDir: string): DB {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "suction.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  // DB-4: SQLite's lower() only folds ASCII; the team writes German, so "contains" folds the whole of Unicode.
  db.function("casefold", { deterministic: true }, (s: unknown) => (typeof s === "string" ? s.toLocaleLowerCase() : null));
  // DB-5: the sort key of text: ignores case and accents (ä sorts as a, ß as ss).
  db.function("sortkey", { deterministic: true }, (s: unknown) =>
    typeof s !== "string" ? null : /^[\x00-\x7f]*$/.test(s) ? s.toLowerCase() : s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").toLocaleLowerCase(),
  );
  return db;
}
