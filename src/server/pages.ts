import { compareTitles, type Mutation, type PageStatus, type TitleHit, type TrashedPage, type TreePage } from "../shared/pages.ts";
import * as Y from "yjs";
import { imageIds } from "./collab.ts";
import { sortKey, type DB } from "./db.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { anyHidden, anyHiddenColumn, canSee, isHidden, visibleChildren, visiblePages, type Reader } from "./hidden.ts";
import type { Filter, RowResponse, RowsResponse, Sort } from "../shared/databases.ts";
import { applyViewMutation } from "./views.ts";
import { applyDatabaseMutation, filterSql, listProperties, loadCells, loadLinks, relatedDatabases, sortSql } from "./databases.ts";

/** A mutation the server refuses, with a sentence that says why. */
export class MutationError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

type PageRow = { id: string; parent_id: string | null; kind: string; deleted_at: string | null };

const TREE: ChangeEvent = { type: "tree" };

/** PG-1: every page and database that is not in the trash. Rows are not in the tree. */
export function listTree(db: DB): TreePage[] {
  const pages = db
    .prepare(
      `select id, parent_id as parentId, kind, title, ai_edited_by as aiEditedBy from pages
       where deleted_at is null and kind != 'row' order by created_at`,
    )
    .all() as TreePage[];
  // AI-6: the marker is sent only where there is one, so the tree stays as small as before.
  for (const page of pages) if (page.aiEditedBy === null) delete page.aiEditedBy;
  // AI-11: the few marked pages come from their own index, not from behind every page's body.
  const marked = new Set(db.prepare("select id from pages where hidden_from_ai = 1").pluck().all() as string[]);
  if (marked.size) for (const page of pages) if (marked.has(page.id)) page.hiddenFromAi = true;
  return pages;
}

function find(db: DB, id: string): PageRow | undefined {
  return db.prepare("select id, parent_id, kind, deleted_at from pages where id = ?").get(id) as PageRow | undefined;
}

/** CO-4: whether a page with this id was deleted permanently. */
function isPurged(db: DB, id: string): boolean {
  return db.prepare("select 1 from purged_pages where id = ?").get(id) !== undefined;
}

/** AI-11: to an AI, a hidden page does not exist. */
const findFor = (db: DB, reader: Reader, id: string) => (canSee(db, reader, id) ? find(db, id) : undefined);

function requirePage(db: DB, reader: Reader, id: string): PageRow {
  const page = findFor(db, reader, id);
  if (!page) throw new MutationError(404, `Page ${id} does not exist.`);
  return page;
}

/** A new parent must be a page (not a database or row) that is not in the trash. */
function requireParent(db: DB, reader: Reader, parentId: string | null) {
  if (parentId === null) return;
  const parent = findFor(db, reader, parentId);
  if (!parent || parent.deleted_at) throw new MutationError(400, "The chosen parent page does not exist or is in the trash.");
  if (parent.kind !== "page") throw new MutationError(400, "Pages can only be placed under other pages or at the top level.");
}

/** The ids of a page and all pages below it, trashed ones included. */
function subtree(db: DB, id: string): string[] {
  return (
    db
      .prepare(
        `with recursive sub(id) as (select ? union select p.id from pages p join sub on p.parent_id = sub.id)
         select id from sub`,
      )
      .all(id) as { id: string }[]
  ).map((r) => r.id);
}

/** The same without what is in the trash already. */
const liveSubtree = (db: DB, id: string) =>
  db.prepare("select id from pages where deleted_at is null and id in (select value from json_each(?))").pluck().all(JSON.stringify(subtree(db, id))) as string[];

/**
 * PG-6: a trashed page and every page below it that was deleted at the same
 * moment. One `page.delete` stamps one timestamp on the whole subtree, while a
 * sub-page trashed earlier keeps its own, older one and so is not part of the set.
 */
function trashSet(db: DB, id: string): string[] {
  return (
    db
      .prepare(
        `with recursive sub(id) as (
           select id from pages where id = ?
           union
           select p.id from pages p join sub on p.parent_id = sub.id
           where p.deleted_at = (select deleted_at from pages where id = ?)
         ) select id from sub`,
      )
      .all(id, id) as { id: string }[]
  ).map((r) => r.id);
}

/**
 * PG-6: what deleting a trashed page permanently removes: its set, and the rows trashed earlier from the
 * databases in it, which are nothing without their database.
 */
function purgeSet(db: DB, id: string): string[] {
  const set = trashSet(db, id);
  const rows = db
    .prepare("select id from pages where kind = 'row' and parent_id in (select value from json_each(?))")
    .pluck()
    .all(JSON.stringify(set)) as string[];
  return [...new Set([...set, ...rows])];
}

/**
 * PG-6: deletes the images that the page bodies of a set show and the pictures their drawings had before
 * (PG-8), except images a page outside the set still shows or its drawings had (both can be copied to another
 * page). Run before the set's pages go, which takes their list of pictures along.
 */
function deleteImagesOf(db: DB, set: string) {
  const docs = db
    .prepare("select doc from pages where id in (select value from json_each(?)) and doc is not null")
    .all(set) as { doc: Buffer }[];
  const ids = new Set(db.prepare("select file_id from drawing_pictures where page_id in (select value from json_each(?))").pluck().all(set) as string[]);
  for (const { doc } of docs) {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, doc);
    for (const id of imageIds(ydoc)) ids.add(id);
  }
  // The id is in the doc as text (Yjs stores strings as UTF-8), so instr() finds it; a false positive only keeps a file.
  const usedElsewhere = db.prepare(
    "select 1 from pages where doc is not null and id not in (select value from json_each(?)) and instr(doc, cast(? as blob)) > 0 limit 1",
  );
  const hadElsewhere = db.prepare("select 1 from drawing_pictures where file_id = ? and page_id not in (select value from json_each(?)) limit 1");
  const remove = db.prepare("delete from files where id = ?");
  for (const id of ids) if (!hadElsewhere.get(id, set) && !usedElsewhere.get(set, id)) remove.run(id);
}

/**
 * PG-6: deletes what the database tables hold for a set of pages (a JSON list of ids): the cell values
 * and links of its rows, links from other rows to them, and for databases their properties and views.
 */
function purgeDatabaseData(db: DB, set: string): string[] {
  const props = "select id from properties where database_id in (select value from json_each(?))";
  // DB-3: the counterparts of the set's relation properties, which sit in other databases, go with them.
  const pairs = db
    .prepare(`select json_extract(options, '$.pair') from properties where type = 'relation' and database_id in (select value from json_each(?)) and json_extract(options, '$.pair') is not null`)
    .pluck()
    .all(set) as string[];
  const pairDatabases = pairs.length
    ? (db.prepare("select distinct database_id from properties where id in (select value from json_each(?))").pluck().all(JSON.stringify(pairs)) as string[])
    : [];
  if (pairs.length) {
    const list = JSON.stringify(pairs);
    db.prepare("delete from relations where property_id in (select value from json_each(?))").run(list);
    db.prepare("delete from cell_values where property_id in (select value from json_each(?))").run(list);
    db.prepare("insert into purged_pages (id) select value from json_each(?) where true on conflict (id) do nothing").run(list);
    db.prepare("delete from properties where id in (select value from json_each(?))").run(list);
  }
  db.prepare(
    `delete from relations where row_id in (select value from json_each(?)) or target_row_id in (select value from json_each(?))
       or property_id in (${props})`,
  ).run(set, set, set);
  db.prepare(
    `delete from cell_values where row_id in (select value from json_each(?)) or property_id in (${props})`,
  ).run(set, set);
  // CO-4: the ids of the deleted properties stay known, so a resent property.create cannot bring one back.
  db.prepare(`insert into purged_pages (id) ${props} on conflict (id) do nothing`).run(set);
  db.prepare("delete from properties where database_id in (select value from json_each(?))").run(set);
  db.prepare("delete from views where database_id in (select value from json_each(?))").run(set);
  return pairDatabases;
}

type RowsQuery = { filters?: Filter[]; sort?: Sort | null; limit?: number; offset?: number };

/** The rows of a database for the app. */
export const listRows = (db: DB, databaseId: string, query: RowsQuery = {}) => rowsFor(db, "person", databaseId, query);

/** AI-11: the same for an AI: hidden rows and columns are left out before anything is counted or cut. */
export const listRowsForAi = (db: DB, databaseId: string, query: RowsQuery) => rowsFor(db, "ai", databaseId, query);

/**
 * DB-1: a database's rows in creation order; DB-4: only those matching every filter; DB-5: or sorted.
 * DB-7: `limit` and `offset` return a slice of that (all rows when `limit` is left out); `total` still counts every matching row.
 */
function rowsFor(db: DB, reader: Reader, databaseId: string, options: RowsQuery): RowsResponse | null {
  const database = db.prepare("select id, title from pages where id = ? and kind = 'database' and deleted_at is null").get(databaseId) as
    | { id: string; title: string }
    | undefined;
  if (!database || !canSee(db, reader, databaseId)) return null;
  const properties = listProperties(db, reader, databaseId); // once: it counts the rows of every select option
  const where = filterSql(db, databaseId, options.filters ?? [], properties);
  const sort = sortSql(db, options.sort, properties);
  const found = db
    .prepare(`select r.id, r.title from pages r ${sort.join} where r.parent_id = ? and r.kind = 'row' and r.deleted_at is null ${visibleChildren(reader, "r")} ${where.sql} order by ${sort.order}`)
    .all(...sort.params, databaseId, ...where.params) as { id: string; title: string }[];
  const total = (db.prepare("select count(*) as n from pages where parent_id = ? and kind = 'row' and deleted_at is null").get(databaseId) as { n: number }).n;
  const start = options.offset ?? 0;
  const slice = found.slice(start, options.limit === undefined ? undefined : start + options.limit);
  // NF-2: cells and links are loaded only for the rows that are returned.
  const wanted = slice.length === total ? undefined : slice.map((r) => r.id);
  const cells = loadCells(db, reader, databaseId, wanted);
  const links = loadLinks(db, reader, databaseId, wanted);
  const rows = slice.map((r) => ({ ...r, cells: cells.get(r.id) ?? {}, links: links.get(r.id) ?? {} }));
  return { database, properties, rows, total: found.length };
}

/** DB-1: a row opened as a page. Null for a missing or trashed row, or for anything that is not a row; for an AI also for a hidden one (AI-11). */
export function getRow(db: DB, reader: Reader, id: string): RowResponse | null {
  const row = db
    .prepare(
      `select r.id, r.title, r.ai_edited_by as aiEditedBy, r.hidden_from_ai as hidden, d.id as databaseId, d.title as databaseTitle, d.parent_id as databaseParentId
       from pages r join pages d on d.id = r.parent_id
       where r.id = ? and r.kind = 'row' and r.deleted_at is null and d.deleted_at is null`,
    )
    .get(id) as { id: string; title: string; aiEditedBy: string | null; hidden: 0 | 1; databaseId: string; databaseTitle: string; databaseParentId: string | null } | undefined;
  if (!row || !canSee(db, reader, id)) return null;
  return {
    id: row.id,
    title: row.title,
    ...(row.aiEditedBy === null ? {} : { aiEditedBy: row.aiEditedBy }),
    ...(row.hidden ? { hiddenFromAi: true } : {}),
    database: { id: row.databaseId, title: row.databaseTitle, parentId: row.databaseParentId },
    properties: listProperties(db, reader, row.databaseId),
    cells: loadCells(db, reader, row.databaseId, [row.id]).get(row.id) ?? {},
    links: loadLinks(db, reader, row.databaseId, [row.id]).get(row.id) ?? {},
  };
}

/** PG-6: the trash lists the root of each deleted set, newest first. */
export function listTrash(db: DB): TrashedPage[] {
  return db
    .prepare(
      `select p.id, p.kind, p.title, p.deleted_at as deletedAt from pages p
       left join pages parent on parent.id = p.parent_id
       where p.deleted_at is not null
         and (parent.id is null or parent.deleted_at is null or parent.deleted_at != p.deleted_at)
       order by p.deleted_at desc, p.id desc`,
    )
    .all() as TrashedPage[];
}

/**
 * PG-4, SE-1: up to 10 untrashed pages, databases and rows whose title contains `q` (ignoring case and
 * accents, so "uber" finds "Übergabe"); titles that start with it first. `exclude` is a page to leave out
 * (the @-list never offers the page being edited).
 */
export function lookupTitles(db: DB, q: string, exclude?: string): TitleHit[] {
  const select = `select p.id, p.kind, p.title, parent.title as parentTitle from pages p
    left join pages parent on parent.id = p.parent_id
    where p.deleted_at is null and p.id is not ?`;
  const skip = exclude ?? null;
  if (q === "") return db.prepare(`${select} order by p.updated_at desc, p.id desc limit 10`).all(skip) as TitleHit[];
  const needle = sortKey(q);
  const hits = db.prepare(`${select} and instr(sortkey(p.title), ?) > 0`).all(skip, needle) as TitleHit[];
  const rank = (h: TitleHit) => (sortKey(h.title).startsWith(needle) ? 0 : 1);
  return hits.sort((a, b) => rank(a) - rank(b) || compareTitles(a, b)).slice(0, 10);
}

/** PG-7: the untrashed pages and rows whose body links to a page, newest change first (AI-11: those this reader may know of). */
export function listBacklinks(db: DB, reader: Reader, id: string): TitleHit[] {
  return db
    .prepare(
      `select p.id, p.kind, p.title, parent.title as parentTitle from page_links l
       join pages p on p.id = l.source_id
       left join pages parent on parent.id = p.parent_id
       where l.target_id = ? and p.deleted_at is null ${visiblePages(reader, "p")} order by p.updated_at desc, p.id desc`,
    )
    .all(id) as TitleHit[];
}

/**
 * PG-4: what a link finds at a page ID. For a trashed page, `restoreId` is the root of
 * its trashed set (the page itself or the nearest ancestor deleted at the same moment),
 * so Restore brings the whole set back where it was (PG-6). Null when the page is gone.
 */
export function pageStatus(db: DB, id: string): PageStatus | null {
  const page = db.prepare("select id, kind, title, deleted_at as deletedAt from pages where id = ?").get(id) as
    | Omit<PageStatus, "restoreId">
    | undefined;
  if (!page) return null;
  let restoreId: string | null = null;
  if (page.deletedAt) {
    restoreId = page.id;
    for (;;) {
      const parent = db
        .prepare(
          `select p.id from pages p join pages c on c.parent_id = p.id where c.id = ? and p.deleted_at = ?`,
        )
        .get(restoreId, page.deletedAt) as { id: string } | undefined;
      if (!parent) break;
      restoreId = parent.id;
    }
  }
  return { ...page, restoreId };
}

/**
 * What changed for the pages a mutation changed (CO-3): the tree if any of them is a page or database,
 * and the rows of every database among them or holding one of them. A row is not in the tree; it belongs
 * to the database it sits in. A set may hold a database deep inside a page, so open tables of it reload too.
 */
function changeEvents(db: DB, ids: string[]): ChangeEvent[] {
  let tree = false;
  const databases: string[] = [];
  for (const id of ids) {
    const page = find(db, id);
    if (!page) continue;
    if (page.kind === "row") {
      if (page.parent_id) databases.push(page.parent_id);
    } else {
      tree = true;
      if (page.kind === "database") databases.push(id);
    }
  }
  // DB-3: relation cells of other databases show these pages' titles and links, so those reload too.
  return [...(tree ? [TREE] : []), ...databaseChanged(...databases, ...relatedDatabases(db, ids))];
}

/**
 * AI-6: the pages whose title or cells a mutation changes (a create counts), read before it is applied.
 * A link changes the cells on both sides (DB-3); renaming or deleting an option changes every cell that
 * holds it, and deleting a property removes its values and, for a relation, the links on both sides.
 * AI-7: and the databases whose schema it changes: a relation is a property on both sides. Column moves,
 * saved views and an option that appears because a cell was given a new value do not count, nor does hiding from AI (AI-11).
 */
function contentTargets(db: DB, m: Mutation): string[] {
  const ids = (sql: string, ...params: string[]) => (db.prepare(sql).all(...params) as { id: string }[]).map((r) => r.id);
  const databaseOf = (propertyId: string) => ids("select database_id as id from properties where id = ?", propertyId);
  switch (m.type) {
    case "page.create":
    case "database.create":
    case "row.create":
    case "page.rename":
      return [m.id];
    case "cell.set":
      return [m.rowId];
    case "relation.link":
    case "relation.unlink":
      return [m.rowId, m.targetRowId];
    case "property.create":
      return [m.databaseId];
    case "relation.create":
      return [m.databaseId, m.targetDatabaseId];
    case "property.rename":
      return databaseOf(m.id);
    case "select.renameOption":
    case "select.deleteOption":
      return [
        ...ids("select row_id as id from cell_values where property_id = ? and text_value = ?", m.propertyId, m.type === "select.renameOption" ? m.from : m.name),
        ...databaseOf(m.propertyId),
      ];
    case "property.delete": {
      const pair = (db.prepare("select json_extract(options, '$.pair') as pair from properties where id = ? and type = 'relation'").get(m.id) as { pair: string | null } | undefined)?.pair ?? m.id;
      return ids(
        `select row_id as id from cell_values where property_id = ?
         union select row_id from relations where property_id in (?, ?)
         union select target_row_id from relations where property_id in (?, ?)
         union select database_id from properties where id in (?, ?)`,
        m.id, m.id, pair, m.id, pair, m.id, pair,
      );
    }
    default:
      return [];
  }
}

/** AI-6: records who changed a page's content last: an AI's key or app name, or null for a person. True if it changed. */
export function setAiMark(db: DB, id: string, aiName: string | null): boolean {
  return db.prepare("update pages set ai_edited_by = ? where id = ? and ai_edited_by is not ?").run(aiName, id, aiName).changes > 0;
}

/**
 * CO-4: applies one mutation. Every mutation is idempotent, so applying it a
 * second time changes nothing. Returns the change events to send (none when nothing changed).
 * AI-6: `aiName` is the key or app when an AI made the change (null for a person); a change of
 * a page's title or cells sets the page's AI marker to it. AI-11: to an AI, what is hidden does not exist.
 */
export function applyMutation(db: DB, m: Mutation, userId: string, aiName: string | null = null): ChangeEvent[] {
  return db.transaction((): ChangeEvent[] => {
    const targets = contentTargets(db, m);
    const events = applyOne(db, m, userId, aiName === null ? "person" : "ai");
    let databaseMarked = false;
    if (events.length > 0) for (const id of targets) if (setAiMark(db, id, aiName) && find(db, id)?.kind === "database") databaseMarked = true;
    // AI-7: a database's marker is shown from the tree, which a change of its schema does not reload by itself.
    return databaseMarked && !events.some((e) => e.type === "tree") ? [...events, TREE] : events;
  })();
}

function applyOne(db: DB, m: Mutation, userId: string, reader: Reader): ChangeEvent[] {
  const none: ChangeEvent[] = [];
  const now = new Date().toISOString();
  return db.transaction((): ChangeEvent[] => {
    switch (m.type) {
      case "page.create": {
        // A create sent again changes nothing, also after the page was deleted permanently.
        if (find(db, m.id) || isPurged(db, m.id)) return none;
        requireParent(db, reader, m.parentId);
        db.prepare(
          `insert into pages (id, parent_id, kind, title, created_by, created_at, updated_at)
           values (?, ?, 'page', ?, ?, ?, ?) on conflict (id) do nothing`,
        ).run(m.id, m.parentId, m.title, userId, now, now);
        return [TREE];
      }
      case "database.create": {
        if (find(db, m.id) || isPurged(db, m.id)) return none;
        requireParent(db, reader, m.parentId);
        db.prepare(
          `insert into pages (id, parent_id, kind, title, created_by, created_at, updated_at)
           values (?, ?, 'database', ?, ?, ?, ?) on conflict (id) do nothing`,
        ).run(m.id, m.parentId, m.title, userId, now, now);
        return [TREE];
      }
      case "row.create": {
        if (find(db, m.id) || isPurged(db, m.id)) return none;
        const database = findFor(db, reader, m.databaseId);
        if (!database || database.deleted_at || database.kind !== "database") {
          throw new MutationError(400, "The database for this row does not exist or is in the trash.");
        }
        db.prepare(
          `insert into pages (id, parent_id, kind, title, created_by, created_at, updated_at)
           values (?, ?, 'row', ?, ?, ?, ?) on conflict (id) do nothing`,
        ).run(m.id, m.databaseId, m.title, userId, now, now);
        return databaseChanged(m.databaseId);
      }
      case "property.create":
      case "relation.create":
      case "relation.link":
      case "relation.unlink":
      case "property.rename":
      case "property.move":
      case "property.delete":
      case "cell.set":
      case "select.renameOption":
      case "select.deleteOption":
        return applyDatabaseMutation(db, m, reader);
      case "page.hideFromAi":
      case "property.hideFromAi": {
        if (reader === "ai") throw new MutationError(400, "Only a person can change what is hidden from AI.");
        if (m.type === "property.hideFromAi") return applyDatabaseMutation(db, m, reader);
        if (requirePage(db, reader, m.id).deleted_at) throw new MutationError(400, "Pages in the trash cannot be changed. Restore the page first.");
        const changed = db.prepare("update pages set hidden_from_ai = ? where id = ? and hidden_from_ai != ?").run(Number(m.hidden), m.id, Number(m.hidden)).changes > 0;
        return changed ? changeEvents(db, [m.id]) : none;
      }
      case "view.create":
      case "view.rename":
      case "view.update":
      case "view.delete":
        return applyViewMutation(db, m);
      case "page.rename": {
        // PG-6: pages in the trash stay as they were deleted; restoring is the way back.
        if (requirePage(db, reader, m.id).deleted_at) throw new MutationError(400, "Pages in the trash cannot be changed. Restore the page first.");
        const changed = db.prepare("update pages set title = ?, updated_at = ? where id = ? and title != ?").run(m.title, now, m.id, m.title).changes > 0;
        return changed ? changeEvents(db, [m.id]) : none;
      }
      case "page.move": {
        const page = requirePage(db, reader, m.id);
        if (page.kind === "row") throw new MutationError(400, "Rows stay in their database and cannot be moved.");
        // A trashed page keeps its place, so its set restores as it was deleted (PG-6, CO-4).
        if (page.deleted_at) throw new MutationError(400, "Pages in the trash cannot be moved. Restore the page first.");
        if (page.parent_id === m.parentId) return none;
        if (m.parentId !== null && canSee(db, reader, m.parentId) && subtree(db, m.id).includes(m.parentId)) {
          throw new MutationError(400, "A page cannot be moved under itself or one of its sub-pages.");
        }
        requireParent(db, reader, m.parentId);
        // AI-11: an AI cannot move what it cannot see. A hidden column is hidden wherever its database is, so it does not count.
        if (reader === "ai" && anyHidden(db, liveSubtree(db, m.id))) throw new MutationError(400, "This page holds content you may not change; ask a person to move it.");
        db.prepare("update pages set parent_id = ?, updated_at = ? where id = ?").run(m.parentId, now, m.id);
        return [TREE];
      }
      case "page.delete": {
        requirePage(db, reader, m.id);
        // PG-6: the page goes to the trash with all its sub-pages (and a database with its rows).
        const ids = subtree(db, m.id);
        if (reader === "ai") {
          // AI-11: an AI cannot trash what it cannot see.
          const set = liveSubtree(db, m.id);
          if (anyHidden(db, set) || anyHiddenColumn(db, set)) throw new MutationError(400, "This page holds content you may not change; ask a person to delete it.");
        }
        const update = db.prepare("update pages set deleted_at = ? where id = ? and deleted_at is null");
        let changed = 0;
        for (const id of ids) changed += update.run(now, id).changes;
        return changed > 0 ? changeEvents(db, ids) : none;
      }
      case "page.restore": {
        const page = requirePage(db, reader, m.id);
        if (!page.deleted_at) return none;
        const parent = page.parent_id ? find(db, page.parent_id) : undefined;
        // Versions before 1.0.0 could leave a row in the trash when its database was purged.
        if (page.kind === "row" && !parent) throw new MutationError(400, "Its database was deleted permanently, so this row cannot be restored.");
        // The set comes back at its old place. A parent deleted permanently has already put its
        // children at the top level (see page.purge); a parent in the trash must be restored first. So a
        // restore never changes where a page sits, and sending it again changes nothing (CO-4).
        if (parent?.deleted_at) {
          throw new MutationError(400, page.kind === "row" ? "Restore its database first." : "Restore its parent page first.");
        }
        const set = trashSet(db, m.id);
        db.prepare("update pages set deleted_at = null where id in (select value from json_each(?))").run(JSON.stringify(set));
        return changeEvents(db, set);
      }
      case "page.purge": {
        const page = find(db, m.id);
        if (!page) {
          // Already purged, or never existed: nothing to do, also when sent again (CO-4). The id is
          // remembered, so a create that arrives later cannot bring a page back under it.
          db.prepare("insert into purged_pages (id) values (?) on conflict (id) do nothing").run(m.id);
          return none;
        }
        if (!page.deleted_at) throw new MutationError(400, "Only pages in the trash can be deleted permanently.");
        const members = purgeSet(db, m.id);
        const set = JSON.stringify(members);
        const events = changeEvents(db, members);
        // Sub-pages trashed on their own earlier stay in the trash, now at the top level. AI-11: one that is
        // hidden only through a page above it is marked itself, so losing that place does not show it to AI.
        const kept = db
          .prepare("select id from pages where parent_id in (select value from json_each(?)) and id not in (select value from json_each(?))")
          .pluck()
          .all(set, set) as string[];
        for (const id of kept) {
          if (isHidden(db, id)) db.prepare("update pages set hidden_from_ai = 1 where id = ?").run(id);
          db.prepare("update pages set parent_id = null where id = ?").run(id);
        }
        deleteImagesOf(db, set);
        events.push(...databaseChanged(...purgeDatabaseData(db, set)));
        // PG-7: the links from and to the set's pages.
        db.prepare("delete from page_links where source_id in (select value from json_each(?)) or target_id in (select value from json_each(?))").run(set, set);
        db.prepare("delete from page_links_read where page_id in (select value from json_each(?))").run(set);
        db.prepare("delete from pages where id in (select value from json_each(?))").run(set);
        // CO-4: remember the ids, so a create sent again does not bring them back.
        db.prepare("insert into purged_pages (id) select value from json_each(?) where true on conflict (id) do nothing").run(set);
        return events;
      }
    }
  })();
}
