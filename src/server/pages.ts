import type { Mutation, TreePage } from "../shared/pages.ts";
import type { DB } from "./db.ts";

/** A mutation the server refuses, with a sentence that says why. */
export class MutationError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

type PageRow = { id: string; parent_id: string | null; kind: string; deleted_at: string | null };

/** PG-1: every page and database that is not in the trash. Rows are not in the tree. */
export function listTree(db: DB): TreePage[] {
  return db
    .prepare(
      `select id, parent_id as parentId, kind, title from pages
       where deleted_at is null and kind != 'row' order by created_at`,
    )
    .all() as TreePage[];
}

function find(db: DB, id: string): PageRow | undefined {
  return db.prepare("select id, parent_id, kind, deleted_at from pages where id = ?").get(id) as PageRow | undefined;
}

function requirePage(db: DB, id: string): PageRow {
  const page = find(db, id);
  if (!page) throw new MutationError(404, `Page ${id} does not exist.`);
  return page;
}

/** A new parent must be a page (not a database or row) that is not in the trash. */
function requireParent(db: DB, parentId: string | null) {
  if (parentId === null) return;
  const parent = find(db, parentId);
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

/**
 * CO-4: applies one mutation. Every mutation is idempotent, so applying it a
 * second time changes nothing. Returns whether the tree changed.
 */
export function applyMutation(db: DB, m: Mutation, userId: string): boolean {
  const now = new Date().toISOString();
  return db.transaction(() => {
    switch (m.type) {
      case "page.create": {
        if (find(db, m.id)) return false;
        requireParent(db, m.parentId);
        db.prepare(
          `insert into pages (id, parent_id, kind, title, created_by, created_at, updated_at)
           values (?, ?, 'page', ?, ?, ?, ?) on conflict (id) do nothing`,
        ).run(m.id, m.parentId, m.title, userId, now, now);
        return true;
      }
      case "page.rename": {
        requirePage(db, m.id);
        return db.prepare("update pages set title = ?, updated_at = ? where id = ? and title != ?").run(m.title, now, m.id, m.title).changes > 0;
      }
      case "page.move": {
        const page = requirePage(db, m.id);
        if (page.kind === "row") throw new MutationError(400, "Rows stay in their database and cannot be moved.");
        if (page.parent_id === m.parentId) return false;
        if (m.parentId !== null && subtree(db, m.id).includes(m.parentId)) {
          throw new MutationError(400, "A page cannot be moved under itself or one of its sub-pages.");
        }
        requireParent(db, m.parentId);
        db.prepare("update pages set parent_id = ?, updated_at = ? where id = ?").run(m.parentId, now, m.id);
        return true;
      }
      case "page.delete": {
        requirePage(db, m.id);
        // PG-6: the page goes to the trash with all its sub-pages (and a database with its rows).
        const ids = subtree(db, m.id);
        const update = db.prepare("update pages set deleted_at = ? where id = ? and deleted_at is null");
        let changed = 0;
        for (const id of ids) changed += update.run(now, id).changes;
        return changed > 0;
      }
    }
  })();
}
