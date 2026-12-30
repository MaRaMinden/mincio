import type { Hocuspocus } from "@hocuspocus/server";
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { MAX_TEXT, parseCell, type Property } from "../shared/databases.ts";
import { elementExtensions } from "../shared/elements.ts";
import { markdownToDoc } from "../shared/markdown.ts";
import type { Mutation } from "../shared/pages.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { BODY_FIELD, type AiContext } from "./collab.ts";
import { listProperties, loadLinks } from "./databases.ts";
import type { DB } from "./db.ts";
import { applyEdit, readBlocks, replaceSection, replaceText } from "./edit.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { applyMutation, MutationError, setAiMark } from "./pages.ts";
import { pageLink } from "./read.ts";

/**
 * AI-6: the write tools' logic. Every database change runs through applyMutation (CO-4), as the
 * credential's user and with the AI marker; page bodies change through Hocuspocus, so open editors
 * get the edit at once and merge it with what people type.
 */
export type Writer = {
  db: DB;
  hocuspocus: Hocuspocus;
  emit: (event: ChangeEvent) => void;
  userId: string;
  /** The API key's or AI app's name, shown in the AI marker. */
  aiName: string;
};

export type Cells = Record<string, unknown>;
/** What to change in a page body: AI-6 adds to it or swaps it, AI-8 replaces one part of it. */
export type BodyEdit = { markdown: string } & (
  | { mode: "append" | "replace" }
  | { mode: "replace_text"; find: string }
  | { mode: "replace_section"; heading: string }
);

const schema = getSchema(elementExtensions);

type PageRecord = { id: string; kind: "page" | "database" | "row"; title: string; parent_id: string | null; deleted_at: string | null };

function find(db: DB, id: string): PageRecord | undefined {
  return db.prepare("select id, kind, title, parent_id, deleted_at from pages where id = ?").get(id) as PageRecord | undefined;
}

/** A page that exists and is not in the trash, or a one-sentence error. */
function live(db: DB, id: string): PageRecord {
  const page = find(db, id);
  if (!page) throw new MutationError(404, `Page ${id} does not exist; use search to find one.`);
  if (page.deleted_at) throw new MutationError(400, `Page ${id} is in the trash; restore it in mincio first.`);
  return page;
}

const link = (db: DB, id: string) => {
  const page = find(db, id);
  return page ? pageLink(page.id, page.title) : `/p/${id}`;
};

/** Applies mutations in one transaction (all or nothing), then sends their change events, each once. */
function apply(w: Writer, mutations: Mutation[]) {
  const events = w.db.transaction(() => mutations.flatMap((m) => applyMutation(w.db, m, w.userId, w.aiName)))();
  const seen = new Set<string>();
  for (const event of events) {
    const key = JSON.stringify(event);
    if (!seen.has(key)) w.emit(event);
    seen.add(key);
  }
}

/** What to reload when a page's AI marker changed: the tree for pages, the database for rows. */
function markerEvents(page: PageRecord): ChangeEvent[] {
  return page.kind === "row" && page.parent_id ? databaseChanged(page.parent_id) : [{ type: "tree" }];
}

const isEmptyParagraph = (node: JSONContent | undefined) => node?.type === "paragraph" && !(node.content ?? []).length;

/**
 * Writes Markdown into a page body through Hocuspocus. `append` keeps the body and adds the new
 * elements after it (an empty last paragraph is dropped first); `replace` swaps the whole body.
 * The fragment is updated by difference, so unchanged elements, and what people type in them, stay.
 * AI-8: `replace_text` and `replace_section` find, check and change their part in one step on the live
 * document, so text that is not saved yet counts, and an error leaves the body as it was.
 */
async function writeBody(w: Writer, page: PageRecord, edit: BodyEdit) {
  const { markdown, mode } = edit;
  const context: AiContext = { ai: w.aiName };
  const connection = await w.hocuspocus.openDirectConnection(page.id, context);
  let changed = true;
  try {
    await connection.transact((doc) => {
      const fragment = doc.getXmlFragment(BODY_FIELD);
      if (mode === "replace_text" || mode === "replace_section") {
        const blocks = readBlocks(fragment);
        changed = applyEdit(fragment, blocks, mode === "replace_text" ? replaceText(blocks, edit.find, markdown) : replaceSection(blocks, edit.heading, markdown));
        return;
      }
      const added = (markdownToDoc(markdown).content ?? []).filter((node) => !isEmptyParagraph(node));
      let content = added;
      if (mode === "append") {
        const current = (yXmlFragmentToProsemirrorJSON(fragment) as JSONContent).content ?? [];
        while (current.length && isEmptyParagraph(current.at(-1))) current.pop();
        content = [...current, ...added];
      }
      prosemirrorJSONToYXmlFragment(schema, { type: "doc", content: content.length ? content : [{ type: "paragraph" }] }, fragment);
    });
  } finally {
    await connection.disconnect();
  }
  if (changed && setAiMark(w.db, page.id, w.aiName)) for (const event of markerEvents(page)) w.emit(event);
}

const sameName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "accent" }) === 0;

/**
 * The mutations that set `cells` (property name -> value) on a row of `databaseId`. Validates every
 * value first, so a bad one changes nothing. "Name" is the title.
 */
function cellMutations(db: DB, rowId: string, databaseId: string, cells: Cells): Mutation[] {
  const properties = listProperties(db, databaseId);
  const out: Mutation[] = [];
  for (const [name, value] of Object.entries(cells)) {
    if (sameName(name, "Name")) {
      if (typeof value !== "string") throw new MutationError(400, "Name is the row's title and takes text.");
      out.push({ type: "page.rename", id: rowId, title: value });
      continue;
    }
    const property = properties.find((p) => sameName(p.name, name));
    if (!property) {
      throw new MutationError(400, `Unknown property '${name}'. Properties: ${["Name", ...properties.map((p) => p.name)].join(", ")}.`);
    }
    if (property.type === "relation") out.push(...relationMutations(db, rowId, databaseId, property, value));
    else out.push({ type: "cell.set", rowId, propertyId: property.id, value: cellText(property, value) });
  }
  return out;
}

/** A text, number or select value as the text typed into a cell (DB-2), checked for the property's type. */
function cellText(property: Property, value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new MutationError(400, `${property.name} takes ${property.type === "number" ? "a number" : property.type === "select" ? "an option name" : property.type === "date" ? "a date as YYYY-MM-DD" : "text"}, or null to empty it.`);
  }
  const text = String(value);
  const parsed = parseCell(property.type, text);
  if (!parsed.ok) {
    throw new MutationError(
      400,
      property.type === "number"
        ? `${property.name} takes a number such as 12 or -3.5, not '${text.slice(0, 40)}'; send null to empty it.`
        : property.type === "date"
          ? `${property.name} takes a date as YYYY-MM-DD, such as 2027-03-01, not '${text.slice(0, 40)}'; send null to empty it.`
          : `${property.name} takes at most ${MAX_TEXT.toLocaleString("en")} characters; send a shorter value.`,
    );
  }
  return text;
}

/** DB-3: the links and unlinks that make a relation cell hold exactly `value` (a list of row ids of the target database). */
function relationMutations(db: DB, rowId: string, databaseId: string, property: Property, value: unknown): Mutation[] {
  const target = property.relation!;
  const ids = value === null || value === "" ? [] : value;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    throw new MutationError(400, `${property.name} links to rows of ${target.targetTitle}: send a list of their ids, or null to empty it.`);
  }
  for (const id of ids) {
    const row = find(db, id);
    if (!row || row.kind !== "row" || row.parent_id !== target.targetDatabaseId || row.deleted_at) {
      throw new MutationError(400, `${id} is not a row of ${target.targetTitle}; use query_database on ${target.targetTitle} to find its rows.`);
    }
  }
  const current = (loadLinks(db, databaseId, [rowId]).get(rowId)?.[property.id] ?? []).map((l) => l.id);
  const wanted = [...new Set(ids as string[])];
  return [
    ...wanted.filter((id) => !current.includes(id)).map((id): Mutation => ({ type: "relation.link", propertyId: property.id, rowId, targetRowId: id })),
    ...current.filter((id) => !wanted.includes(id)).map((id): Mutation => ({ type: "relation.unlink", propertyId: property.id, rowId, targetRowId: id })),
  ];
}

export async function createPage(w: Writer, input: { title: string; parent_id?: string | null; markdown?: string }): Promise<string> {
  const id = uuidv7();
  apply(w, [{ type: "page.create", id, parentId: input.parent_id ?? null, title: input.title }]);
  if (input.markdown) await writeBody(w, live(w.db, id), { markdown: input.markdown, mode: "replace" });
  return `Created ${link(w.db, id)}.`;
}

export async function createRow(w: Writer, input: { database_id: string; title: string; cells?: Cells; markdown?: string }): Promise<string> {
  const database = live(w.db, input.database_id);
  if (database.kind !== "database") throw new MutationError(400, `Page ${database.id} is not a database; use search to find one.`);
  const id = uuidv7();
  apply(w, [{ type: "row.create", id, databaseId: database.id, title: input.title }, ...cellMutations(w.db, id, database.id, input.cells ?? {})]);
  if (input.markdown) await writeBody(w, live(w.db, id), { markdown: input.markdown, mode: "replace" });
  return `Created ${link(w.db, id)} in ${link(w.db, database.id)}.`;
}

export async function editPage(w: Writer, input: { id: string } & BodyEdit): Promise<string> {
  const page = live(w.db, input.id);
  if (page.kind === "database") throw new MutationError(400, "A database has no body to edit; use create_row or update_row for its rows.");
  await writeBody(w, page, input);
  return `Updated ${link(w.db, page.id)}.`;
}

export function updateRow(w: Writer, input: { id: string; cells: Cells }): string {
  const row = live(w.db, input.id);
  if (row.kind !== "row" || !row.parent_id) throw new MutationError(400, `Page ${row.id} is not a database row; use rename_page or edit_page for pages.`);
  apply(w, cellMutations(w.db, row.id, row.parent_id, input.cells));
  return `Updated ${link(w.db, row.id)}.`;
}

export function renamePage(w: Writer, input: { id: string; title: string }): string {
  const page = live(w.db, input.id);
  apply(w, [{ type: "page.rename", id: page.id, title: input.title }]);
  return `Renamed to ${link(w.db, page.id)}.`;
}

export function movePage(w: Writer, input: { id: string; parent_id: string | null }): string {
  const page = live(w.db, input.id);
  apply(w, [{ type: "page.move", id: page.id, parentId: input.parent_id }]);
  return input.parent_id === null ? `Moved ${link(w.db, page.id)} to the top level.` : `Moved ${link(w.db, page.id)} under ${link(w.db, input.parent_id)}.`;
}

export function trashPage(w: Writer, input: { id: string }): string {
  const page = live(w.db, input.id);
  apply(w, [{ type: "page.delete", id: page.id }]);
  return `Moved ${link(w.db, page.id)} to the trash; it can be restored there.`;
}
