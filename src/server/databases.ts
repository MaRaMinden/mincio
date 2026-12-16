// DB-2: properties and cells of a database. pages.ts hands the property and cell mutations to
// `applyDatabaseMutation` and uses `listProperties` and `loadCells` to answer the rows endpoints.
// DB-3 (relations), DB-4 (filters) and DB-5 (sort and column order) build on these.
import {
  MAX_PROPERTIES,
  parseCell,
  propertyNameError,
  sortError,
  type Sort,
  type CellValue,
  type Property,
  type PropertyType,
} from "../shared/databases.ts";
import type { Mutation } from "../shared/pages.ts";
import type { DB } from "./db.ts";
import type { ChangeEvent } from "./events.ts";
import { MutationError } from "./pages.ts";

type PropertyRow = { id: string; database_id: string; name: string; type: PropertyType; position: number; options: string };
type DatabaseMutation = Extract<
  Mutation,
  { type: "property.create" | "property.rename" | "property.delete" | "property.move" | "cell.set" | "select.renameOption" | "select.deleteOption" }
>;

/** The names of a select property's options, in order. Stored as `{"options": [...]}` in `properties.options`. */
function optionNames(row: Pick<PropertyRow, "options">): string[] {
  const parsed = JSON.parse(row.options) as { options?: unknown };
  return Array.isArray(parsed.options) ? (parsed.options as string[]) : [];
}

function setOptions(db: DB, id: string, names: string[]) {
  db.prepare("update properties set options = ? where id = ?").run(JSON.stringify({ options: names }), id);
}

/** A database's properties in column order. Select options come with the number of untrashed rows that use them. */
export function listProperties(db: DB, databaseId: string): Property[] {
  const rows = db
    .prepare("select id, database_id, name, type, position, options from properties where database_id = ? order by position, id")
    .all(databaseId) as PropertyRow[];
  const used = db.prepare(
    `select count(*) from cell_values c join pages r on r.id = c.row_id
     where c.property_id = ? and c.text_value = ? and r.deleted_at is null`,
  );
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    position: p.position,
    options: p.type === "select" ? optionNames(p).map((name) => ({ name, rows: used.pluck().get(p.id, name) as number })) : null,
  }));
}

/** The cells of some rows of one database, by row id; an empty cell has no entry. */
export function loadCells(db: DB, databaseId: string, rowIds?: string[]): Map<string, Record<string, CellValue>> {
  const cells = new Map<string, Record<string, CellValue>>();
  const found = db
    .prepare(
      `select c.row_id, c.property_id, p.type, c.text_value, c.number_value
       from cell_values c join properties p on p.id = c.property_id
       where p.database_id = ? ${rowIds ? "and c.row_id in (select value from json_each(?))" : ""}`,
    )
    .all(...(rowIds ? [databaseId, JSON.stringify(rowIds)] : [databaseId])) as {
    row_id: string;
    property_id: string;
    type: PropertyType;
    text_value: string | null;
    number_value: number | null;
  }[];
  for (const c of found) {
    const value = c.type === "number" ? c.number_value : c.text_value;
    if (value === null) continue;
    const row = cells.get(c.row_id) ?? {};
    row[c.property_id] = value;
    cells.set(c.row_id, row);
  }
  return cells;
}

/**
 * DB-5: the join and `order by` for a sort. Empty values come last in both directions (the empty flag
 * is always ascending); ties keep creation order.
 */
export function sortSql(db: DB, databaseId: string, sort?: Sort | null): { join: string; order: string; params: string[] } {
  const tie = "r.created_at, r.id";
  if (!sort) return { join: "", order: tie, params: [] };
  const error = sortError(listProperties(db, databaseId), sort);
  if (error) throw new MutationError(400, error);
  const dir = sort.direction === "desc" ? "desc" : "asc";
  if (sort.property === "title") return { join: "", order: `r.title = '' , sortkey(r.title) ${dir}, ${tie}`, params: [] };
  const type = (db.prepare("select type from properties where id = ?").get(sort.property) as { type: PropertyType }).type;
  const [empty, key] = type === "number" ? ["s.number_value is null", "s.number_value"] : ["s.text_value is null", "sortkey(s.text_value)"];
  return {
    join: "left join cell_values s on s.row_id = r.id and s.property_id = ?",
    order: `${empty}, ${key} ${dir}, ${tie}`,
    params: [sort.property],
  };
}

function requireProperty(db: DB, id: string): PropertyRow {
  const property = db.prepare("select id, database_id, name, type, position, options from properties where id = ?").get(id) as PropertyRow | undefined;
  if (!property) throw new MutationError(404, `Property ${id} does not exist.`);
  return property;
}

function requireSelect(db: DB, id: string): PropertyRow {
  const property = requireProperty(db, id);
  if (property.type !== "select") throw new MutationError(400, "Only select properties have options.");
  return property;
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Applies a property, cell or option mutation. Every one is idempotent (CO-4). */
export function applyDatabaseMutation(db: DB, m: DatabaseMutation): ChangeEvent[] {
  const none: ChangeEvent[] = [];
  const changed = (databaseId: string): ChangeEvent[] => [{ type: "database", id: databaseId }];
  switch (m.type) {
    case "property.create": {
      // A deleted property's id is remembered (purged_pages, like a purged page's), so a create that arrives again cannot bring it back (CO-4).
      if (db.prepare("select 1 from properties where id = ?").get(m.id) || db.prepare("select 1 from purged_pages where id = ?").get(m.id)) return none;
      const database = db.prepare("select deleted_at from pages where id = ? and kind = 'database'").get(m.databaseId) as { deleted_at: string | null } | undefined;
      if (!database || database.deleted_at) throw new MutationError(400, "The database does not exist or is in the trash.");
      const others = db.prepare("select name, position from properties where database_id = ?").all(m.databaseId) as { name: string; position: number }[];
      if (others.length >= MAX_PROPERTIES) throw new MutationError(400, `A database can have at most ${MAX_PROPERTIES} properties besides the title.`);
      const error = propertyNameError(others, m.name);
      if (error) throw new MutationError(400, error);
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
      const property = requireProperty(db, m.id);
      const name = m.name.trim();
      if (name === property.name) return none;
      const others = db.prepare("select name from properties where database_id = ? and id != ?").all(property.database_id, m.id) as { name: string }[];
      const error = propertyNameError(others, name);
      if (error) throw new MutationError(400, error);
      db.prepare("update properties set name = ? where id = ?").run(name, m.id);
      return changed(property.database_id);
    }
    case "property.delete": {
      const property = db.prepare("select database_id from properties where id = ?").get(m.id) as { database_id: string } | undefined;
      db.prepare("insert into purged_pages (id) values (?) on conflict (id) do nothing").run(m.id);
      if (!property) return none;
      db.prepare("delete from relations where property_id = ?").run(m.id);
      db.prepare("delete from cell_values where property_id = ?").run(m.id);
      db.prepare("delete from properties where id = ?").run(m.id);
      return changed(property.database_id);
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
      const property = requireProperty(db, m.propertyId);
      const row = db.prepare("select parent_id, kind from pages where id = ?").get(m.rowId) as { parent_id: string | null; kind: string } | undefined;
      if (!row || row.kind !== "row") throw new MutationError(404, `Row ${m.rowId} does not exist.`);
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
      const property = requireSelect(db, m.propertyId);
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
      const target = names.find((n) => n !== m.from && sameName(n, to));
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
      const property = requireSelect(db, m.propertyId);
      const names = optionNames(property);
      if (!names.includes(m.name)) return none;
      setOptions(db, property.id, names.filter((n) => n !== m.name));
      db.prepare("delete from cell_values where property_id = ? and text_value = ?").run(property.id, m.name);
      return changed(property.database_id);
    }
  }
}
