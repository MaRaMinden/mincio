import { z } from "zod";

/** A page as the sidebar tree sees it (PG-1). Rows are never part of the tree. */
export type TreePage = {
  id: string;
  parentId: string | null;
  kind: "page" | "database";
  title: string;
};

/** PG-6: one entry of the trash: the root of a deleted set (a page and what was deleted with it). */
export type TrashedPage = {
  id: string;
  kind: "page" | "database" | "row";
  title: string;
  deletedAt: string;
};

/** PG-1: an empty title shows as "Untitled". */
export function displayTitle(title: string): string {
  return title.trim() === "" ? "Untitled" : title;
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
]);
export type Mutation = z.infer<typeof Mutation>;
