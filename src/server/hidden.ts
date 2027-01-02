import type { DB } from "./db.ts";

/**
 * AI-11: the one place that decides what is hidden from AI. A page is hidden when it, or a page or
 * database above it, is marked; a column when it is marked itself. Everything an AI reads or writes
 * goes through the conditions below with the reader "ai"; for a person they leave nothing out.
 */
export type Reader = "person" | "ai";

/** The ids of all hidden pages, databases and rows, as a subquery. It names no outer column, so SQLite runs it once per query. */
const HIDDEN_PAGES = `(with recursive hidden(id) as (
    select id from pages where hidden_from_ai = 1
    union select below.id from pages below join hidden on below.parent_id = hidden.id
  ) select id from hidden)`;

/** The `and …` clause that leaves out pages (the alias `page` in the outer query) this reader must not know of. */
export const visiblePages = (reader: Reader, page: string) => (reader === "ai" ? `and ${page}.id not in ${HIDDEN_PAGES}` : "");

/** The same, faster, for the pages or rows directly under a visible parent or at the top level: there only their own mark counts. */
export const visibleChildren = (reader: Reader, page: string) => (reader === "ai" ? `and ${page}.id not in (select id from pages where hidden_from_ai = 1)` : "");

/** The same for a query on `properties`. */
export const visibleProperties = (reader: Reader) => (reader === "ai" ? "and hidden_from_ai = 0" : "");

/** Whether one page, database or row is hidden from AI, by its own mark or one above it. */
export function isHidden(db: DB, id: string): boolean {
  return (
    db
      .prepare(
        `with recursive up(id, parent_id) as (
           select id, parent_id from pages where id = ?
           union select p.id, p.parent_id from pages p join up on p.id = up.parent_id
         ) select 1 from up join pages p on p.id = up.id where p.hidden_from_ai = 1`,
      )
      .get(id) !== undefined
  );
}

/** Whether this reader may know of one page, database or row. */
export const canSee = (db: DB, reader: Reader, id: string) => reader === "person" || !isHidden(db, id);

/** Whether any of these pages, databases and rows is hidden. */
export const anyHidden = (db: DB, ids: string[]) => db.prepare(`select 1 from json_each(?) where value in ${HIDDEN_PAGES} limit 1`).get(JSON.stringify(ids)) !== undefined;

/** Whether any of these pages is a database with a hidden column. */
export const anyHiddenColumn = (db: DB, ids: string[]) =>
  db.prepare("select 1 from properties where hidden_from_ai = 1 and database_id in (select value from json_each(?)) limit 1").get(JSON.stringify(ids)) !== undefined;
