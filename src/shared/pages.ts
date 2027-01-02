import { z } from "zod";
import { FiltersSchema, SortSchema } from "./databases.ts";

/** A page as the sidebar tree sees it (PG-1). Rows are never part of the tree. */
export type TreePage = {
  id: string;
  parentId: string | null;
  kind: "page" | "database";
  title: string;
  /** AI-6: the key or app whose change came last, while no person has changed the title or body since; left out when none. */
  aiEditedBy?: string | null;
  /** AI-11: marked "Hide from AI" itself; left out when not. What is under a marked page is hidden too. */
  hiddenFromAi?: boolean;
};

/** PG-6: one entry of the trash: the root of a deleted set (a page and what was deleted with it). */
export type TrashedPage = {
  id: string;
  kind: "page" | "database" | "row";
  title: string;
  deletedAt: string;
};

/** PG-4: one entry of the @-list: a page, database or row whose title matches. */
export type TitleHit = {
  id: string;
  kind: "page" | "database" | "row";
  title: string;
  /** The title of the parent page (or the database a row belongs to), if any. */
  parentTitle: string | null;
};

/** SE-1: a full-text hit of the search box. */
export type TextHit = TitleHit & { snippet: string };

/** SE-1: what the search box lists: title hits first, then text hits not already listed. */
export type SearchResult = { titles: TitleHit[]; text: TextHit[] };

/** PG-4: what a link to a page finds there: open, in the trash, and which set to restore. */
export type PageStatus = {
  id: string;
  kind: "page" | "database" | "row";
  title: string;
  deletedAt: string | null;
  /** The root of the trashed set this page belongs to; null when it is not in the trash. */
  restoreId: string | null;
};

const PAGE_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * PG-4: the page ID in a pasted text that is exactly one mincio page URL
 * (`/p/<id>` or `<this origin>/p/<id>`); anything else gives null.
 */
export function pageIdFromUrl(text: string, origin: string): string | null {
  const escaped = origin.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const match = new RegExp(`^(?:${escaped})?/p/(${PAGE_ID})$`, "i").exec(text.trim());
  return match ? match[1]!.toLowerCase() : null;
}

/** PG-1: an empty title shows as "Untitled". */
export function displayTitle(title: string): string {
  return title.trim() === "" ? "Untitled" : title;
}

/** What follows a hit's title: " · Team" for a page under Team, " · row in Contacts" for a row. */
export function hitContext(hit: TitleHit): string {
  if (!hit.parentTitle && hit.parentTitle !== "") return "";
  return hit.kind === "row" ? `row in ${displayTitle(hit.parentTitle)}` : displayTitle(hit.parentTitle);
}

/** PG-1: pages sort alphabetically, ignoring case, by the title they show. */
export function compareTitles(a: { title: string; id: string }, b: { title: string; id: string }): number {
  return (
    displayTitle(a.title).localeCompare(displayTitle(b.title), "en", { sensitivity: "base" }) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** The ids of a page and all pages below it. */
export function subtreeIds(pages: TreePage[], rootId: string): Set<string> {
  const children = new Map<string | null, string[]>();
  for (const p of pages) children.set(p.parentId, [...(children.get(p.parentId) ?? []), p.id]);
  const ids = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return ids;
}

/**
 * PG-1: where "Move to…" may put a page: any page that is not the page itself,
 * one of its sub-pages, a database or a row. `null` is the top level.
 */
export function moveTargets(pages: TreePage[], id: string): TreePage[] {
  const excluded = subtreeIds(pages, id);
  return pages.filter((p) => p.kind === "page" && !excluded.has(p.id)).sort(compareTitles);
}

const id = z.uuid({ version: "v7" });
const title = z.string().max(500);

/**
 * CO-4: every change to the database goes through one mutation queue. Each
 * mutation is idempotent: creates carry their client-made ID, updates set
 * absolute values, so sending one twice changes nothing.
 */
export const Mutation = z.discriminatedUnion("type", [
  z.object({ type: z.literal("page.create"), id, parentId: id.nullable(), title }),
  z.object({ type: z.literal("page.rename"), id, title }),
  z.object({ type: z.literal("page.move"), id, parentId: id.nullable() }),
  z.object({ type: z.literal("page.delete"), id }),
  z.object({ type: z.literal("page.restore"), id }),
  z.object({ type: z.literal("page.purge"), id }),
  // DB-1: a database is a page that holds rows; a row is a page in a database.
  z.object({ type: z.literal("database.create"), id, parentId: id.nullable(), title }),
  z.object({ type: z.literal("row.create"), id, databaseId: id, title }),
  // DB-2: properties and cells. A relation property (DB-3) has its own create mutation below; the type of a property never changes.
  z.object({ type: z.literal("property.create"), id, databaseId: id, name: z.string().max(200), propertyType: z.enum(["text", "number", "select", "date"]) }),
  z.object({ type: z.literal("property.rename"), id, name: z.string().max(200) }),
  z.object({ type: z.literal("property.delete"), id }),
  // DB-5: moves columns by setting absolute positions (at most one per property), so a replay changes nothing.
  z.object({ type: z.literal("property.move"), databaseId: id, positions: z.array(z.object({ id, position: z.number().int().min(1).max(1_000_000) })).min(1).max(50) }),
  // `value` is what was typed; the server parses it for the property's type. Empty or null empties the cell.
  z.object({ type: z.literal("cell.set"), rowId: id, propertyId: id, value: z.string().max(20_000).nullable() }),
  // DB-3: a relation is created with its counterpart in the target database (which may be the same database).
  // `id` is the property in `databaseId`, `pairId` its counterpart. A link is one fact, set from either side.
  z.object({ type: z.literal("relation.create"), id, pairId: id, databaseId: id, targetDatabaseId: id, name: z.string().max(200) }),
  z.object({ type: z.literal("relation.link"), propertyId: id, rowId: id, targetRowId: id }),
  z.object({ type: z.literal("relation.unlink"), propertyId: id, rowId: id, targetRowId: id }),
  z.object({ type: z.literal("select.renameOption"), propertyId: id, from: z.string().max(200), to: z.string().max(200) }),
  z.object({ type: z.literal("select.deleteOption"), propertyId: id, name: z.string().max(200) }),
  // DB-6: saved views. Updates set absolute values; a deleted view's id cannot be created again.
  z.object({ type: z.literal("view.create"), id, databaseId: id, name: z.string().max(200), filters: FiltersSchema, sort: SortSchema.nullable() }),
  z.object({ type: z.literal("view.rename"), id, name: z.string().max(200) }),
  z.object({ type: z.literal("view.update"), id, filters: FiltersSchema, sort: SortSchema.nullable() }),
  z.object({ type: z.literal("view.delete"), id }),
  // AI-11: marks a page, database or row, or a column, as hidden from AI, or takes the mark away. Only a person can.
  z.object({ type: z.literal("page.hideFromAi"), id, hidden: z.boolean() }),
  z.object({ type: z.literal("property.hideFromAi"), id, hidden: z.boolean() }),
]);
export type Mutation = z.infer<typeof Mutation>;
