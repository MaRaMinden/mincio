// DB-6: saved views of a database: a name with filters and sort. pages.ts hands the view mutations
// to `applyViewMutation`; `GET /api/databases/:id/views` answers with `listViews`.
import { cleanViewState, FiltersSchema, filterError, SortSchema, sortError, viewNameError, type Filter, type Sort, type View } from "../shared/databases.ts";
import type { Mutation } from "../shared/pages.ts";
import type { DB } from "./db.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { listProperties } from "./databases.ts";
import { MutationError } from "./pages.ts";

type ViewMutation = Extract<Mutation, { type: "view.create" | "view.rename" | "view.update" | "view.delete" }>;
type ViewRow = { id: string; database_id: string; name: string; filters: string; sort: string | null };

/**
 * The views of a database in creation order (null if it does not exist). A filter or sort on a property that
 * was deleted, or that no longer fits, is left out here, so a view opens without it and without an error.
 * The stored view keeps it until the next "Update".
 */
export function listViews(db: DB, databaseId: string): View[] | null {
  if (!db.prepare("select 1 from pages where id = ? and kind = 'database'").get(databaseId)) return null;
  const properties = listProperties(db, "person", databaseId);
  const rows = db.prepare("select id, database_id, name, filters, sort from views where database_id = ? order by rowid").all(databaseId) as ViewRow[];
  return rows.map((v) => {
    const filters = FiltersSchema.safeParse(JSON.parse(v.filters));
    const sort = v.sort === null ? null : SortSchema.safeParse(JSON.parse(v.sort));
    const clean = cleanViewState(properties, { filters: filters.success ? filters.data : [], sort: sort && sort.success ? sort.data : null });
    return { id: v.id, name: v.name, ...clean };
  });
}

function requireView(db: DB, id: string): ViewRow {
  const view = db.prepare("select id, database_id, name, filters, sort from views where id = ?").get(id) as ViewRow | undefined;
  if (!view) throw new MutationError(404, `View ${id} does not exist.`);
  return view;
}

/** What a view may hold: filters and a sort that fit the database as it is now. */
function requireFits(db: DB, databaseId: string, filters: Filter[], sort: Sort | null) {
  const properties = listProperties(db, "person", databaseId);
  for (const f of filters) {
    const error = filterError(properties, f);
    if (error) throw new MutationError(400, error);
  }
  const error = sort && sortError(properties, sort);
  if (error) throw new MutationError(400, error);
}

const MAX_VIEWS = 50;

/** Applies a view mutation. Every one is idempotent (CO-4). */
export function applyViewMutation(db: DB, m: ViewMutation): ChangeEvent[] {
  const none: ChangeEvent[] = [];
  switch (m.type) {
    case "view.create": {
      // A deleted view's id is remembered (purged_pages), so a create that arrives again cannot bring it back.
      if (db.prepare("select 1 from views where id = ?").get(m.id) || db.prepare("select 1 from purged_pages where id = ?").get(m.id)) return none;
      const database = db.prepare("select deleted_at from pages where id = ? and kind = 'database'").get(m.databaseId) as { deleted_at: string | null } | undefined;
      if (!database || database.deleted_at) throw new MutationError(400, "The database does not exist or is in the trash.");
      const others = db.prepare("select name from views where database_id = ?").all(m.databaseId) as { name: string }[];
      if (others.length >= MAX_VIEWS) throw new MutationError(400, `A database can have at most ${MAX_VIEWS} views.`);
      const error = viewNameError(others, m.name);
      if (error) throw new MutationError(400, error);
      requireFits(db, m.databaseId, m.filters, m.sort);
      db.prepare("insert into views (id, database_id, name, filters, sort) values (?, ?, ?, ?, ?)").run(
        m.id,
        m.databaseId,
        m.name.trim(),
        JSON.stringify(m.filters),
        m.sort && JSON.stringify(m.sort),
      );
      return databaseChanged(m.databaseId);
    }
    case "view.rename": {
      const view = requireView(db, m.id);
      const name = m.name.trim();
      if (name === view.name) return none;
      const others = db.prepare("select name from views where database_id = ? and id != ?").all(view.database_id, m.id) as { name: string }[];
      const error = viewNameError(others, name);
      if (error) throw new MutationError(400, error);
      db.prepare("update views set name = ? where id = ?").run(name, m.id);
      return databaseChanged(view.database_id);
    }
    case "view.update": {
      const view = requireView(db, m.id);
      requireFits(db, view.database_id, m.filters, m.sort);
      const filters = JSON.stringify(m.filters);
      const sort = m.sort && JSON.stringify(m.sort);
      if (filters === view.filters && sort === view.sort) return none;
      db.prepare("update views set filters = ?, sort = ? where id = ?").run(filters, sort, m.id);
      return databaseChanged(view.database_id);
    }
    case "view.delete": {
      const view = db.prepare("select database_id from views where id = ?").get(m.id) as { database_id: string } | undefined;
      db.prepare("insert into purged_pages (id) values (?) on conflict (id) do nothing").run(m.id);
      if (!view) return none;
      db.prepare("delete from views where id = ?").run(m.id);
      return databaseChanged(view.database_id);
    }
  }
}
