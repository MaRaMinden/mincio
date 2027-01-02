// DB-2: properties and cells of a database. pages.ts hands the property and cell mutations to
// `applyDatabaseMutation` and uses `listProperties` and `loadCells` to answer the rows endpoints.
// DB-3 (relations), DB-4 (filters) and DB-5 (sort and column order) build on these.
import {
  filterError,
  MAX_PROPERTIES,
  type Filter,
  type LinkedRow,
  parseCell,
  resolveDate,
  propertyNameError,
  sortError,
  type Sort,
  type CellValue,
  type Property,
  type PropertyType,
} from "../shared/databases.ts";
import { displayTitle, type Mutation } from "../shared/pages.ts";
import type { DB } from "./db.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { canSee, visibleProperties, type Reader } from "./hidden.ts";
import { MutationError } from "./pages.ts";

type PropertyRow = { id: string; database_id: string; name: string; type: PropertyType; position: number; options: string; hidden_from_ai: 0 | 1 };
type DatabaseMutation = Extract<
  Mutation,
  { type: "property.create" | "relation.create" | "relation.link" | "relation.unlink" | "property.rename" | "property.hideFromAi" | "property.delete" | "property.move" | "cell.set" | "select.renameOption" | "select.deleteOption" }
>;

/** The names of a select property's options, in order. Stored as `{"options": [...]}` in `properties.options`. */
function optionNames(row: Pick<PropertyRow, "options">): string[] {
  const parsed = JSON.parse(row.options) as { options?: unknown };
  return Array.isArray(parsed.options) ? (parsed.options as string[]) : [];
}

/**
 * A relation property's `options`: `{"target": <database>, "pair": <the counterpart property>, "primary": bool}`.
 * The property the user made is the primary one, and each link is stored once under it
 * (`relations.row_id` is a row of its database, `target_row_id` a row of the target); the counterpart reads it backwards.
 */
export type RelationOptions = { target: string; pair: string; primary: boolean };

function relationOptions(row: Pick<PropertyRow, "options" | "type" | "id">): RelationOptions {
  if (row.type !== "relation") throw new MutationError(400, "Only relation properties hold links.");
  return JSON.parse(row.options) as RelationOptions;
}

function setOptions(db: DB, id: string, names: string[]) {
  db.prepare("update properties set options = ? where id = ?").run(JSON.stringify({ options: names }), id);
}

/** A database's properties in column order (AI-11: those this reader may know of). Select options come with the number of untrashed rows that use them. */
export function listProperties(db: DB, reader: Reader, databaseId: string): Property[] {
  const rows = db
    .prepare(`select id, database_id, name, type, position, options, hidden_from_ai from properties where database_id = ? ${visibleProperties(reader)} order by position, id`)
    .all(databaseId) as PropertyRow[];
  const used = db.prepare(
    `select count(*) from cell_values c join pages r on r.id = c.row_id
     where c.property_id = ? and c.text_value = ? and r.deleted_at is null`,
  );
  const pairName = db.prepare("select name from properties where id = ?").pluck();
  const title = db.prepare("select title from pages where id = ?").pluck();
  return rows.map((p) => {
    const relation = p.type === "relation" ? (JSON.parse(p.options) as RelationOptions) : null;
    return {
      id: p.id,
      name: p.name,
      type: p.type,
      position: p.position,
      options: p.type === "select" ? optionNames(p).map((name) => ({ name, rows: used.pluck().get(p.id, name) as number })) : null,
      relation: relation && {
        targetDatabaseId: relation.target,
        targetTitle: (title.get(relation.target) as string | undefined) ?? "",
        pairId: relation.pair,
        pairName: (pairName.get(relation.pair) as string | undefined) ?? "",
      },
      ...(p.hidden_from_ai ? { hiddenFromAi: true } : {}),
    };
  });
}

/**
 * DB-3: the links of the rows of one database (all of them, or the listed ones), by row id and property id.
 * A row or linked row in the trash is left out, so it disappears from cells on both sides and comes back on restore.
 * AI-11: a visible relation column shows an AI every link, also one to a hidden row.
 */
export function loadLinks(db: DB, reader: Reader, databaseId: string, rowIds?: string[]): Map<string, Record<string, LinkedRow[]>> {
  const links = new Map<string, Record<string, LinkedRow[]>>();
  const props = db
    .prepare(`select id, type, options from properties where database_id = ? and type = 'relation' ${visibleProperties(reader)}`)
    .all(databaseId) as { id: string; type: "relation"; options: string }[];
  for (const p of props) {
    const { pair, primary } = JSON.parse(p.options) as RelationOptions;
    // Primary: this database's rows are in row_id. Counterpart: they are in target_row_id, and the links sit under the pair.
    const [own, other] = primary ? ["row_id", "target_row_id"] : ["target_row_id", "row_id"];
    const found = db
      .prepare(
        `select r.${own} as owner, t.id, t.title, t.created_at from relations r
         join pages t on t.id = r.${other} and t.deleted_at is null
         where r.property_id = ? ${rowIds ? `and r.${own} in (select value from json_each(?))` : ""}`,
      )
      .all(...(rowIds ? [primary ? p.id : pair, JSON.stringify(rowIds)] : [primary ? p.id : pair])) as { owner: string; id: string; title: string; created_at: string }[];
    for (const f of found) {
      const row = links.get(f.owner) ?? {};
      (row[p.id] ??= []).push({ id: f.id, title: f.title, created_at: f.created_at } as LinkedRow & { created_at: string });
      links.set(f.owner, row);
    }
    // NF-2: each row's links are ordered here, by creation and then id: most rows have none or one, so this is cheaper than SQLite's temporary sort of every link.
    for (const row of links.values()) {
      const list = row[p.id] as (LinkedRow & { created_at?: string })[] | undefined;
      if (!list) continue;
      if (list.length > 1) list.sort((a, b) => (a.created_at! < b.created_at! ? -1 : a.created_at! > b.created_at! ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const l of list) delete l.created_at;
    }
  }
  return links;
}

/** The databases that a row or database's relation properties link to: their cells show this page's title and links. */
export function relatedDatabases(db: DB, ids: string[]): string[] {
  return db
    .prepare(
      `select distinct json_extract(p.options, '$.target') from properties p
       where p.type = 'relation' and p.database_id in (
         select parent_id from pages where kind = 'row' and id in (select value from json_each(?))
         union select id from pages where kind = 'database' and id in (select value from json_each(?)))`,
    )
    .pluck()
    .all(JSON.stringify(ids), JSON.stringify(ids)) as string[];
}

/** The cells of some rows of one database, by row id; an empty cell has no entry. */
export function loadCells(db: DB, reader: Reader, databaseId: string, rowIds?: string[]): Map<string, Record<string, CellValue>> {
  const cells = new Map<string, Record<string, CellValue>>();
  // NF-2: read plain arrays (no object per cell) and look the property type up in JS.
  const types = new Map((db.prepare(`select id, type from properties where database_id = ? ${visibleProperties(reader)}`).all(databaseId) as { id: string; type: PropertyType }[]).map((p) => [p.id, p.type]));
  const found = (
    rowIds
      ? db
          .prepare("select c.row_id, c.property_id, c.text_value, c.number_value from cell_values c where c.row_id in (select value from json_each(?))")
          .raw()
          .all(JSON.stringify(rowIds))
      : db
          .prepare("select c.row_id, c.property_id, c.text_value, c.number_value from pages r join cell_values c on c.row_id = r.id where r.parent_id = ? and r.kind = 'row'")
          .raw()
          .all(databaseId)
  ) as [string, string, string | null, number | null][];
  for (const [rowId, propertyId, text, number] of found) {
    const type = types.get(propertyId);
    const value = type === "number" ? number : text;
    if (type === undefined || value === null) continue;
    let row = cells.get(rowId);
    if (!row) cells.set(rowId, (row = {}));
    row[propertyId] = value;
  }
  return cells;
}

/**
 * DB-5: the join and `order by` for a sort. Empty values come last in both directions (the empty flag
 * is always ascending); ties keep creation order.
 */
export function sortSql(db: DB, sort: Sort | null | undefined, properties: Property[]): { join: string; order: string; params: string[] } {
  const tie = "r.created_at, r.id";
  if (!sort) return { join: "", order: tie, params: [] };
  const error = sortError(properties, sort);
  if (error) throw new MutationError(400, error);
  const dir = sort.direction === "desc" ? "desc" : "asc";
  if (sort.property === "title") return { join: "", order: `r.title = '' , sortkey(r.title) ${dir}, ${tie}`, params: [] };
  const type = (db.prepare("select type from properties where id = ?").get(sort.property) as { type: PropertyType }).type;
  // DB-8: YYYY-MM-DD sorts chronologically as it is.
  const [empty, key] =
    type === "number" ? ["s.number_value is null", "s.number_value"] : ["s.text_value is null", type === "date" ? "s.text_value" : "sortkey(s.text_value)"];
  return {
    join: "left join cell_values s on s.row_id = r.id and s.property_id = ?",
    order: `${empty}, ${key} ${dir}, ${tie}`,
    params: [sort.property],
  };
}

/**
 * DB-4: SQL (with its parameters) for a condition on row `r` (a `pages` alias in the outer query)
 * that holds when `r` has a cell value matching `cond` in this property. An empty cell has no
 * `cell_values` row, so no comparison ever matches it.
 * NF-2: the lookup is always by primary key (row, property); comparisons on `+c.column` keep SQLite from
 * choosing the value indexes, which would scan every cell of the property once per row.
 */
function cellExists(propertyId: string, cond: string, ...params: (string | number)[]) {
  return {
    sql: `exists (select 1 from cell_values c where c.row_id = r.id and c.property_id = ? and ${cond})`,
    params: [propertyId, ...params] as (string | number)[],
  };
}

/**
 * DB-4: SQL for "row `r` is linked, through this relation property, to a row not in the trash"
 * (to `target` only, when given). DB-3 stores each link once, under the primary property;
 * the counterpart reads it reversed.
 */
function linkExists(property: Property & { primary: boolean; pair: string }, target?: string) {
  const [self, other] = property.primary ? ["row_id", "target_row_id"] : ["target_row_id", "row_id"];
  const propertyId = property.primary ? property.id : property.pair;
  return {
    sql: `exists (select 1 from relations l join pages o on o.id = l.${other} and o.deleted_at is null
           where l.property_id = ? and l.${self} = r.id ${target === undefined ? "" : `and l.${other} = ?`})`,
    params: (target === undefined ? [propertyId] : [propertyId, target]) as (string | number)[],
  };
}

/** DB-4: the `and …` clauses (with parameters) that keep only the rows of `databaseId` that match every filter. */
export function filterSql(db: DB, databaseId: string, filters: Filter[], properties: Property[]): { sql: string; params: (string | number)[] } {
  const raw = new Map(
    (db.prepare("select id, options from properties where database_id = ?").all(databaseId) as { id: string; options: string }[]).map((p) => [p.id, JSON.parse(p.options) as { pair?: string; primary?: boolean }]),
  );
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  for (const f of filters) {
    const error = filterError(properties, f);
    if (error) throw new MutationError(400, error);
    const property = properties.find((p) => p.id === f.property)!;
    const relation = () => ({ ...property, primary: raw.get(property.id)?.primary !== false, pair: raw.get(property.id)?.pair ?? "" });
    let part: { sql: string; params: (string | number)[] };
    switch (f.op) {
      case "contains": part = cellExists(f.property, "instr(casefold(c.text_value), casefold(?)) > 0", f.value); break;
      case "equals":
        // DB-8: filterError has matched the value to the type: a number, or a date (relative ones are resolved now).
        part = typeof f.value === "number" ? cellExists(f.property, "+c.number_value = ?", f.value) : cellExists(f.property, "+c.text_value = ?", resolveDate(f.value));
        break;
      case "before": part = cellExists(f.property, "+c.text_value < ?", resolveDate(f.value)); break;
      case "after": part = cellExists(f.property, "+c.text_value > ?", resolveDate(f.value)); break;
      case "lt": part = cellExists(f.property, "+c.number_value < ?", f.value); break;
      case "gt": part = cellExists(f.property, "+c.number_value > ?", f.value); break;
      case "any_of": part = cellExists(f.property, "+c.text_value in (select value from json_each(?))", JSON.stringify(f.value)); break;
      case "relation_contains": part = linkExists(relation(), f.value); break;
      case "is_empty":
      case "is_not_empty": {
        const has = property.type === "relation" ? linkExists(relation()) : cellExists(f.property, "1");
        part = { sql: f.op === "is_empty" ? `not ${has.sql}` : has.sql, params: has.params };
      }
    }
    clauses.push(`and ${part.sql}`);
    params.push(...part.params);
  }
  return { sql: clauses.join(" "), params };
}

/** AI-11: to an AI, a hidden column or one of a hidden database does not exist. */
function requireProperty(db: DB, reader: Reader, id: string): PropertyRow {
  const property = db.prepare(`select id, database_id, name, type, position, options, hidden_from_ai from properties where id = ? ${visibleProperties(reader)}`).get(id) as PropertyRow | undefined;
  if (!property || !canSee(db, reader, property.database_id)) throw new MutationError(404, `Property ${id} does not exist.`);
  return property;
}

function requireSelect(db: DB, reader: Reader, id: string): PropertyRow {
  const property = requireProperty(db, reader, id);
  if (property.type !== "select") throw new MutationError(400, "Only select properties have options.");
  return property;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a new or renamed property has to fit next to. */
type Neighbour = Pick<PropertyRow, "name" | "position" | "hidden_from_ai">;

/** AI-11: the refusal of a name or a column that only a hidden column explains does not say so. */
const isSeen = (reader: Reader) => (p: Neighbour) => reader === "person" || !p.hidden_from_ai;

/** DB-2: refuses a name that does not fit next to the database's other properties. */
function requireName(reader: Reader, others: Neighbour[], name: string) {
  const error = propertyNameError(others.filter(isSeen(reader)), name) ?? (propertyNameError(others, name) && `The name “${name.trim()}” is not available`);
  if (error) throw new MutationError(400, error);
}

/** DB-2: refuses `added` more properties when that is too many. */
function requireRoom(reader: Reader, properties: Neighbour[], added: number) {
  if (properties.length + added <= MAX_PROPERTIES) return;
  if (properties.filter(isSeen(reader)).length + added <= MAX_PROPERTIES) throw new MutationError(400, "This database cannot take another property");
  throw new MutationError(400, `A database can have at most ${MAX_PROPERTIES} properties besides the title.`);
}

/** DB-2: the other option that renaming `from` to `to` merges it into, or undefined when it is a plain rename. */
export function mergeTarget(names: string[], from: string, to: string): string | undefined {
  return names.find((n) => n !== from && sameName(n, to));
}

/** DB-6: saved views that filter on an option follow its new name; after a merge the name is in the filter once. */
function renameInViews(db: DB, property: PropertyRow, from: string, to: string) {
  const views = db.prepare("select id, filters from views where database_id = ?").all(property.database_id) as { id: string; filters: string }[];
  for (const view of views) {
    const filters = (JSON.parse(view.filters) as Filter[]).map((f) =>
      f.property === property.id && f.op === "any_of" ? { ...f, value: [...new Set(f.value.map((v) => (v === from ? to : v)))] } : f,
    );
    const next = JSON.stringify(filters);
    if (next !== view.filters) db.prepare("update views set filters = ? where id = ?").run(next, view.id);
  }
}

/** Applies a property, cell or option mutation. Every one is idempotent (CO-4). AI-11: what is hidden from `reader` does not exist for it. */
export function applyDatabaseMutation(db: DB, m: DatabaseMutation, reader: Reader): ChangeEvent[] {
  const none: ChangeEvent[] = [];
  type Found = { title: string; parent_id: string | null; kind: string; deleted_at: string | null };
  const page = (id: string) =>
    canSee(db, reader, id) ? (db.prepare("select title, parent_id, kind, deleted_at from pages where id = ?").get(id) as Found | undefined) : undefined;
  const openDatabase = (id: string) => {
    const found = page(id);
    return found?.kind === "database" && !found.deleted_at ? found : undefined;
  };
  const neighbours = (databaseId: string) => db.prepare("select id, name, position, hidden_from_ai from properties where database_id = ?").all(databaseId) as (Neighbour & { id: string })[];
  const changed = (databaseId: string): ChangeEvent[] => databaseChanged(databaseId);
  switch (m.type) {
    case "property.create": {
      // A deleted property's id is remembered (purged_pages, like a purged page's), so a create that arrives again cannot bring it back (CO-4).
      if (db.prepare("select 1 from properties where id = ?").get(m.id) || db.prepare("select 1 from purged_pages where id = ?").get(m.id)) return none;
      if (!openDatabase(m.databaseId)) throw new MutationError(400, "The database does not exist or is in the trash.");
      const others = neighbours(m.databaseId);
      requireRoom(reader, others, 1);
      requireName(reader, others, m.name);
      const position = others.reduce((max, p) => Math.max(max, p.position), 0) + 1;
      db.prepare("insert into properties (id, database_id, name, type, position, options) values (?, ?, ?, ?, ?, ?)").run(
        m.id,
        m.databaseId,
        m.name.trim(),
        m.propertyType,
        position,
        m.propertyType === "select" ? JSON.stringify({ options: [] }) : "{}",
      );
      return changed(m.databaseId);
    }
    case "property.rename": {
      const property = requireProperty(db, reader, m.id);
      const name = m.name.trim();
      if (name === property.name) return none;
      requireName(reader, neighbours(property.database_id).filter((p) => p.id !== m.id), name);
      db.prepare("update properties set name = ? where id = ?").run(name, m.id);
      return changed(property.database_id);
    }
    case "property.hideFromAi": {
      const property = requireProperty(db, reader, m.id);
      if (Boolean(property.hidden_from_ai) === m.hidden) return none;
      db.prepare("update properties set hidden_from_ai = ? where id = ?").run(Number(m.hidden), m.id);
      return changed(property.database_id);
    }
    case "relation.create": {
      if (db.prepare("select 1 from properties where id = ?").get(m.id) || db.prepare("select 1 from purged_pages where id = ?").get(m.id)) return none;
      if (m.pairId === m.id || db.prepare("select 1 from properties where id = ?").get(m.pairId) || db.prepare("select 1 from purged_pages where id = ?").get(m.pairId)) {
        throw new MutationError(400, "The counterpart property already exists.");
      }
      const source = openDatabase(m.databaseId);
      const target = openDatabase(m.targetDatabaseId);
      if (!source || !target) throw new MutationError(400, "The database does not exist or is in the trash.");
      const own = neighbours(m.databaseId);
      const others = m.targetDatabaseId === m.databaseId ? own : neighbours(m.targetDatabaseId);
      requireRoom(reader, own, m.targetDatabaseId === m.databaseId ? 2 : 1);
      requireRoom(reader, others, 1);
      requireName(reader, own, m.name);
      // The counterpart is named after the source database; a name that is taken gets a number.
      const taken = [...others.map((p) => p.name), ...(m.targetDatabaseId === m.databaseId ? [m.name.trim()] : [])];
      const base = displayTitle(source.title);
      let pairName = base;
      for (let n = 2; taken.some((t) => sameName(t, pairName)); n++) {
        // AI-11: the next number would give the hidden column away.
        if (others.some((p) => !isSeen(reader)(p) && sameName(p.name, pairName))) {
          throw new MutationError(400, `The counterpart column cannot be named “${pairName}”, which is not available in the target database`);
        }
        pairName = `${base} ${n}`;
      }
      const next = (list: { position: number }[]) => list.reduce((max, p) => Math.max(max, p.position), 0) + 1;
      const insert = db.prepare("insert into properties (id, database_id, name, type, position, options) values (?, ?, ?, 'relation', ?, ?)");
      insert.run(m.id, m.databaseId, m.name.trim(), next(own), JSON.stringify({ target: m.targetDatabaseId, pair: m.pairId, primary: true }));
      insert.run(m.pairId, m.targetDatabaseId, pairName, next(m.targetDatabaseId === m.databaseId ? [...own, { position: next(own) }] : others), JSON.stringify({ target: m.databaseId, pair: m.id, primary: false }));
      return databaseChanged(m.databaseId, m.targetDatabaseId);
    }
    case "relation.link":
    case "relation.unlink": {
      const property = requireProperty(db, reader, m.propertyId);
      const { target, pair, primary } = relationOptions(property);
      const row = page(m.rowId);
      const other = page(m.targetRowId);
      // AI-11: an AI cannot remove a link to a hidden row either.
      if (reader === "ai" && !(row && other)) throw new MutationError(404, `Row ${row ? m.targetRowId : m.rowId} does not exist.`);
      if (m.type === "relation.link") {
        if (!row || row.kind !== "row") throw new MutationError(404, `Row ${m.rowId} does not exist.`);
        if (!other || other.kind !== "row") throw new MutationError(404, `Row ${m.targetRowId} does not exist.`);
        if (row.parent_id !== property.database_id) throw new MutationError(400, "The row belongs to another database.");
        if (other.parent_id !== target) throw new MutationError(400, "Only rows of the linked database can be linked.");
        if (row.deleted_at || other.deleted_at) throw new MutationError(400, "A row in the trash cannot be linked.");
      } else if (row?.deleted_at || other?.deleted_at) {
        // PG-6, DB-3: a trashed row's links come back with it, so they cannot be removed meanwhile.
        throw new MutationError(400, "A row in the trash cannot be unlinked. Restore the row first.");
      }
      // One stored link, whichever side it was edited from.
      const [storedRow, storedProperty, storedTarget] = primary ? [m.rowId, property.id, m.targetRowId] : [m.targetRowId, pair, m.rowId];
      const result =
        m.type === "relation.link"
          ? db.prepare("insert into relations (row_id, property_id, target_row_id) values (?, ?, ?) on conflict do nothing").run(storedRow, storedProperty, storedTarget)
          : db.prepare("delete from relations where row_id = ? and property_id = ? and target_row_id = ?").run(storedRow, storedProperty, storedTarget);
      return result.changes > 0 ? databaseChanged(property.database_id, target) : none;
    }
    case "property.delete": {
      const property = db.prepare("select database_id, type, options from properties where id = ?").get(m.id) as
        | { database_id: string; type: PropertyType; options: string }
        | undefined;
      db.prepare("insert into purged_pages (id) values (?) on conflict (id) do nothing").run(m.id);
      if (!property) return none;
      const doomed = [m.id];
      const events = [property.database_id];
      if (property.type === "relation") {
        // DB-3: both sides go, with every link (stored under the primary property).
        const { pair } = JSON.parse(property.options) as RelationOptions;
        const pairDatabase = db.prepare("select database_id from properties where id = ?").pluck().get(pair) as string | undefined;
        db.prepare("insert into purged_pages (id) values (?) on conflict (id) do nothing").run(pair);
        doomed.push(pair);
        if (pairDatabase) events.push(pairDatabase);
      }
      for (const id of doomed) {
        db.prepare("delete from relations where property_id = ?").run(id);
        db.prepare("delete from cell_values where property_id = ?").run(id);
        db.prepare("delete from properties where id = ?").run(id);
      }
      return databaseChanged(...events);
    }
    case "property.move": {
      const database = db.prepare("select deleted_at from pages where id = ? and kind = 'database'").get(m.databaseId) as { deleted_at: string | null } | undefined;
      if (!database || database.deleted_at) throw new MutationError(400, "The database does not exist or is in the trash.");
      const find = db.prepare("select database_id, position from properties where id = ?");
      const moves = m.positions.map((p) => ({ ...p, current: find.get(p.id) as { database_id: string; position: number } | undefined }));
      // A property deleted in the meantime is skipped, so a replayed move still works.
      if (moves.some((p) => p.current && p.current.database_id !== m.databaseId)) throw new MutationError(400, "A property belongs to another database.");
      const todo = moves.filter((p) => p.current && p.current.position !== p.position);
      if (todo.length === 0) return none;
      const update = db.prepare("update properties set position = ? where id = ?");
      for (const p of todo) update.run(p.position, p.id);
      return changed(m.databaseId);
    }
    case "cell.set": {
      const property = requireProperty(db, reader, m.propertyId);
      const row = page(m.rowId);
      if (!row || row.kind !== "row") throw new MutationError(404, `Row ${m.rowId} does not exist.`);
      if (row.deleted_at) throw new MutationError(400, "Rows in the trash cannot be changed. Restore the row first.");
      if (row.parent_id !== property.database_id) throw new MutationError(400, "The property belongs to another database.");
      const parsed = parseCell(property.type, m.value ?? "");
      if (!parsed.ok) throw new MutationError(400, parsed.error);
      let value = parsed.value;
      let options: string[] | null = null;
      if (property.type === "select" && typeof value === "string") {
        // Typing a new value creates the option; an existing one is matched ignoring case.
        const names = optionNames(property);
        const existing = names.find((n) => sameName(n, value as string));
        if (existing !== undefined) value = existing;
        else options = [...names, value];
      }
      const current = db.prepare("select text_value, number_value from cell_values where row_id = ? and property_id = ?").get(m.rowId, m.propertyId) as
        | { text_value: string | null; number_value: number | null }
        | undefined;
      const currentValue = property.type === "number" ? (current?.number_value ?? null) : (current?.text_value ?? null);
      if (currentValue === value) return none;
      if (options) setOptions(db, property.id, options);
      if (value === null) {
        db.prepare("delete from cell_values where row_id = ? and property_id = ?").run(m.rowId, m.propertyId);
      } else {
        db.prepare(
          `insert into cell_values (row_id, property_id, text_value, number_value) values (?, ?, ?, ?)
           on conflict (row_id, property_id) do update set text_value = excluded.text_value, number_value = excluded.number_value`,
        ).run(m.rowId, m.propertyId, typeof value === "string" ? value : null, typeof value === "number" ? value : null);
      }
      return changed(property.database_id);
    }
    case "select.renameOption": {
      const property = requireSelect(db, reader, m.propertyId);
      const to = m.to.trim();
      if (to === "") throw new MutationError(400, "Enter a name for the option.");
      const names = optionNames(property);
      if (!names.includes(m.from)) {
        // Sent again after the rename: the new name is there and the old one is not.
        if (names.includes(to)) return none;
        throw new MutationError(400, `The option “${m.from}” does not exist.`);
      }
      if (to === m.from) return none;
      // Renaming onto another option (ignoring case) merges into it. That keeps a replayed rename
      // working after the target exists (CO-4); the UI warns before it sends such a rename.
      const target = mergeTarget(names, m.from, to);
      renameInViews(db, property, m.from, target ?? to);
      if (target !== undefined) {
        setOptions(db, property.id, names.filter((n) => n !== m.from));
        db.prepare("update cell_values set text_value = ? where property_id = ? and text_value = ?").run(target, property.id, m.from);
      } else {
        setOptions(db, property.id, names.map((n) => (n === m.from ? to : n)));
        db.prepare("update cell_values set text_value = ? where property_id = ? and text_value = ?").run(to, property.id, m.from);
      }
      return changed(property.database_id);
    }
    case "select.deleteOption": {
      const property = requireSelect(db, reader, m.propertyId);
      const names = optionNames(property);
      if (!names.includes(m.name)) return none;
      setOptions(db, property.id, names.filter((n) => n !== m.name));
      db.prepare("delete from cell_values where property_id = ? and text_value = ?").run(property.id, m.name);
      return changed(property.database_id);
    }
  }
}
