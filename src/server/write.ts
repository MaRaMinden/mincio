import type { Hocuspocus } from "@hocuspocus/server";
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { MAX_OPTION, MAX_TEXT, parseCell, type Property, type PropertyType } from "../shared/databases.ts";
import { elementExtensions } from "../shared/elements.ts";
import { markdownToDoc } from "../shared/markdown.ts";
import { displayTitle, type Mutation } from "../shared/pages.ts";
import { uuidv7 } from "../shared/uuid.ts";
import { BODY_FIELD, type AiContext } from "./collab.ts";
import { listProperties, loadLinks, mergeTarget } from "./databases.ts";
import type { DB } from "./db.ts";
import { applyEdit, readBlocks, replaceSection, replaceText } from "./edit.ts";
import { databaseChanged, type ChangeEvent } from "./events.ts";
import { isHidden, visibleChildren } from "./hidden.ts";
import { applyMutation, MutationError, setAiMark } from "./pages.ts";
import { markdownText, pageLink } from "./read.ts";

/**
 * AI-6: the write tools' logic. Every database change runs through applyMutation (CO-4), as the
 * credential's user and with the AI marker; page bodies change through Hocuspocus, so open editors
 * get the edit at once and merge it with what people type.
 * AI-11: what is hidden from AI does not exist here. The tools check that for their errors, and applyMutation
 * checks it again in the transaction that changes the data.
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
  if (isHidden(db, id)) return undefined;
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

/** A live database, or a one-sentence error. */
function liveDatabase(db: DB, id: string): PageRecord {
  const page = live(db, id);
  if (page.kind !== "database") throw new MutationError(400, `Page ${page.id} is not a database; use search to find one.`);
  return page;
}

/**
 * Applies mutations in one transaction (all or nothing), then sends their change events, each once.
 * `explain` words the error of the mutation at `index` as a sentence that also says how to fix it.
 */
function apply(w: Writer, mutations: Mutation[], explain?: (message: string, index: number) => string) {
  const events = w.db.transaction(() =>
    mutations.flatMap((m, index) => {
      try {
        return applyMutation(w.db, m, w.userId, w.aiName);
      } catch (error) {
        if (!explain || !(error instanceof MutationError)) throw error;
        throw new MutationError(error.status, explain(error.message.replace(/\.$/, ""), index));
      }
    }),
  )();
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

/** Markdown as the page body's elements, checked against the schema. Throws on Markdown it cannot read, such as very deep nesting. */
function convert(markdown: string): JSONContent[] {
  const doc = markdownToDoc(markdown);
  schema.nodeFromJSON(doc);
  return (doc.content ?? []).filter((node) => !isEmptyParagraph(node));
}

/**
 * Writes Markdown into a page body through Hocuspocus. `append` keeps the body and adds the new
 * elements after it (an empty last paragraph is dropped first); `replace` swaps the whole body.
 * The fragment is updated by difference, so unchanged elements, and what people type in them, stay.
 * AI-8: `replace_text` and `replace_section` find, check and change their part in one step on the live
 * document, so text that is not saved yet counts, and an error leaves the body as it was.
 */
async function writeBody(w: Writer, page: PageRecord, edit: BodyEdit, converted?: JSONContent[]) {
  const { markdown, mode } = edit;
  const context: AiContext = { ai: w.aiName };
  const connection = await w.hocuspocus.openDirectConnection(page.id, context);
  let changed = true;
  try {
    await connection.transact((doc) => {
      // AI-11: opening the document took a moment; the page may have been hidden or trashed meanwhile.
      live(w.db, page.id);
      const fragment = doc.getXmlFragment(BODY_FIELD);
      if (mode === "replace_text" || mode === "replace_section") {
        const blocks = readBlocks(fragment);
        changed = applyEdit(fragment, blocks, mode === "replace_text" ? replaceText(blocks, edit.find, markdown) : replaceSection(blocks, edit.heading, markdown));
        return;
      }
      const added = converted ?? convert(markdown);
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

/** "Name" is how create_row, update_row and query_database call the title column. */
const isTitleName = (name: string) => sameName(name, "Name");

/** The property called `name`, ignoring case. */
const findProperty = (properties: Property[], name: string) => properties.find((p) => p.name === name) ?? properties.find((p) => sameName(p.name, name));

// Names are what users typed: on one line, and as text in the Markdown answer.
const shown = (name: string) => markdownText(name.replace(/[\s\p{Cc}]+/gu, " ").slice(0, 100));
const quoted = (name: string) => `"${shown(name)}"`;

/** At most 30 names for an error, so that it stays short. */
const MAX_LISTED = 30;
const listed = (names: string[]) => names.slice(0, MAX_LISTED).map(shown).join(", ") + (names.length > MAX_LISTED ? ` and ${names.length - MAX_LISTED} more` : "");

function unknownProperty(name: string, names: string[]): MutationError {
  const rest = names.length ? `Properties: ${listed(names)}.` : "The database has no properties yet; add one with add_property.";
  return new MutationError(400, `Unknown property '${shown(name)}'. ${rest}`);
}

/**
 * The mutations that set `cells` (property name -> value) on a row of `databaseId`. Validates every
 * value first, so a bad one changes nothing. "Name" is the title.
 */
function cellMutations(db: DB, rowId: string, databaseId: string, cells: Cells, properties: Property[] = listProperties(db, "ai", databaseId)): Mutation[] {
  const out: Mutation[] = [];
  for (const [name, value] of Object.entries(cells)) {
    if (isTitleName(name)) {
      if (typeof value !== "string") throw new MutationError(400, "Name is the row's title and takes text.");
      out.push({ type: "page.rename", id: rowId, title: value });
      continue;
    }
    const property = findProperty(properties, name);
    if (!property) throw unknownProperty(name, ["Name", ...properties.map((p) => p.name)]);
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
          : `${property.name} takes at most ${(property.type === "select" ? MAX_OPTION : MAX_TEXT).toLocaleString("en")} characters; send a shorter value.`,
    );
  }
  return text;
}

/** DB-3: the links and unlinks that make a relation cell hold exactly `value` (a list of row ids of the target database). */
function relationMutations(db: DB, rowId: string, databaseId: string, property: Property, value: unknown): Mutation[] {
  const target = property.relation!;
  if (isHidden(db, target.targetDatabaseId)) throw new MutationError(400, `An AI cannot change the cells of ${property.name}; leave it out, or ask a person.`);
  const current = (loadLinks(db, "ai", databaseId, [rowId]).get(rowId)?.[property.id] ?? []).map((l) => l.id);
  // AI-11: the cell's links to hidden rows stay, whether `value` names them (as read_page does) or not.
  const kept = current.filter((id) => isHidden(db, id));
  const ids = value === null || value === "" ? [] : value;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    throw new MutationError(400, `${property.name} links to rows of ${target.targetTitle}: send a list of their ids, or null to empty it.`);
  }
  for (const id of ids) {
    if (kept.includes(id)) continue;
    const row = find(db, id);
    if (!row || row.kind !== "row" || row.parent_id !== target.targetDatabaseId || row.deleted_at) {
      throw new MutationError(400, `${id} is not a row of ${target.targetTitle}; use query_database on ${target.targetTitle} to find its rows.`);
    }
  }
  const wanted = [...new Set([...(ids as string[]), ...kept])];
  return [
    ...wanted.filter((id) => !current.includes(id)).map((id): Mutation => ({ type: "relation.link", propertyId: property.id, rowId, targetRowId: id })),
    ...current.filter((id) => !wanted.includes(id)).map((id): Mutation => ({ type: "relation.unlink", propertyId: property.id, rowId, targetRowId: id })),
  ];
}

export async function createPage(w: Writer, input: { title: string; parent_id?: string | null; markdown?: string }): Promise<string> {
  const { body } = readableBody(input.markdown);
  const id = uuidv7();
  apply(w, [{ type: "page.create", id, parentId: input.parent_id ?? null, title: input.title }]);
  if (input.markdown) await writeBody(w, live(w.db, id), { markdown: input.markdown, mode: "replace" }, body ?? undefined);
  return `Created ${link(w.db, id)}.`;
}

/** A row to create, as `create_row` and each item of `create_rows` give it. */
export type RowInput = { title: string; cells?: Cells; markdown?: string };
/** One item of `create_rows`, checked against its schema: the row, or a sentence that says what is wrong. */
export type ParseRow = (item: unknown) => { row: RowInput } | { error: string };

const BAD_MARKDOWN = "its markdown cannot be converted; simplify it, for example with fewer lists or quotes inside each other.";

/** AI-10: lets other requests run between two items of a long call. */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A title in an error: on one line, shortened and as text. */
const shortTitle = (title: string) => {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return markdownText(line.length > 60 ? `${line.slice(0, 60)}…` : line);
};

/** AI-10: names the item an error is about: "Row 37 ('Stiftung X'): unknown property …". */
function rowError(index: number, item: unknown, message: string): MutationError {
  const title = (item as { title?: unknown } | null)?.title;
  const name = typeof title === "string" && title.trim() ? ` ('${shortTitle(title)}')` : "";
  return new MutationError(400, `Row ${index + 1}${name}: ${message.replace(/^Unknown /, "unknown ")}`);
}

/** The body as page elements, or null for no body; `error` when it cannot be converted. */
function convertBody(markdown: string | undefined): { body: JSONContent[] | null } | { error: string } {
  if (!markdown) return { body: null };
  try {
    return { body: convert(markdown) };
  } catch {
    return { error: BAD_MARKDOWN };
  }
}

const badMarkdown = () => BAD_MARKDOWN.replace(/^its/, "Its");

/** The same for a call with one body: Markdown that cannot be converted is an error, before anything is written. */
function readableBody(markdown: string | undefined): { body: JSONContent[] | null } {
  const converted = convertBody(markdown);
  if ("error" in converted) throw new MutationError(400, badMarkdown());
  return converted;
}

type CheckedRow = RowInput & { body: JSONContent[] | null };

/**
 * AI-6, AI-10: creates rows with their cells in one transaction, then writes their bodies one after
 * another. Cells are checked here, before anything is written; `name` words the error of one row.
 * A body that cannot be written leaves its row standing: the returned indexes say which.
 */
async function insertRows(w: Writer, databaseId: string, rows: CheckedRow[], name: (error: MutationError, index: number) => MutationError, invalid?: MutationError) {
  const database = liveDatabase(w.db, databaseId);
  const properties = listProperties(w.db, "ai", database.id);
  // Rows of one call can share a creation time, and the table then orders them by id (DB-5), so the ids ascend.
  const ids = rows.map(() => uuidv7()).sort();
  const rowOf: number[] = [];
  const mutations = rows.flatMap(({ title, cells }, index) => {
    const id = ids[index]!;
    let own: Mutation[];
    try {
      own = [{ type: "row.create", id, databaseId: database.id, title }, ...cellMutations(w.db, id, database.id, cells ?? {}, properties)];
    } catch (error) {
      throw error instanceof MutationError ? name(error, index) : error;
    }
    rowOf.push(...own.map(() => index));
    return own;
  });
  // The first item that failed its own checks comes after the rows before it: their errors are reported first.
  if (invalid) throw invalid;
  apply(w, mutations, (message, index) => name(new MutationError(400, `${message}.`), rowOf[index]!).message);

  const withoutBody: number[] = [];
  for (const [index, { markdown, body }] of rows.entries()) {
    if (!body) continue;
    await pause();
    try {
      await writeBody(w, live(w.db, ids[index]!), { markdown: markdown!, mode: "replace" }, body);
    } catch (error) {
      console.error(error);
      withoutBody.push(index);
    }
  }
  return { database, ids, withoutBody };
}

export async function createRow(w: Writer, input: { database_id: string } & RowInput): Promise<string> {
  liveDatabase(w.db, input.database_id);
  const converted = readableBody(input.markdown);
  const { database, ids, withoutBody } = await insertRows(w, input.database_id, [{ ...input, ...converted }], (error) => error);
  const created = `Created ${link(w.db, ids[0]!)} in ${link(w.db, database.id)}.`;
  return withoutBody.length ? `${created} Its body could not be written; do not create the row again, add the text with edit_page.` : created;
}

/** AI-10. Every item is checked before the first row is written; the first invalid one is named. */
export async function createRows(w: Writer, input: { database_id: string; rows: unknown[] }, parse: ParseRow): Promise<string> {
  liveDatabase(w.db, input.database_id);
  const rows: CheckedRow[] = [];
  let invalid: MutationError | undefined;
  for (const [index, item] of input.rows.entries()) {
    // Converting long Markdown takes a while; others are served in between.
    await pause();
    const parsed = parse(item);
    const checked = "error" in parsed ? parsed : convertBody(parsed.row.markdown);
    if ("error" in checked) {
      invalid = rowError(index, item, checked.error);
      // This item's cells are not checked, but the rows before it are, below.
      break;
    }
    rows.push({ ...(parsed as { row: RowInput }).row, ...checked });
  }
  const { database, ids, withoutBody } = await insertRows(w, input.database_id, rows, (error, index) => rowError(index, input.rows[index], error.message), invalid);

  const lines = ids.map((id, index) => `- ${link(w.db, id)}${withoutBody.includes(index) ? " (no body)" : ""}`);
  const numbers = withoutBody.map((i) => i + 1);
  const failed =
    numbers.length === 0
      ? []
      : [
          `The rows exist, but the ${numbers.length === 1 ? `body of row ${numbers[0]}` : `bodies of rows ${numbers.join(", ")}`} could not be written; do not create them again, add the text with edit_page.`,
        ];
  return [`Created ${ids.length} ${ids.length === 1 ? "row" : "rows"} in ${link(w.db, database.id)}:`, ...failed, ...lines].join("\n");
}

export async function editPage(w: Writer, input: { id: string } & BodyEdit): Promise<string> {
  const page = live(w.db, input.id);
  if (page.kind === "database") throw new MutationError(400, "A database has no body to edit; use create_row or update_row for its rows.");
  // The two modes of AI-8 convert their Markdown together with the text around it.
  const whole = input.mode === "append" || input.mode === "replace";
  try {
    await writeBody(w, page, input, whole ? (readableBody(input.markdown).body ?? undefined) : undefined);
  } catch (error) {
    // Too many levels inside each other for the Markdown reader; the edit is worked out before anything changes.
    if (error instanceof RangeError) throw new MutationError(400, badMarkdown());
    throw error;
  }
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

export type PropertyInput = { name: string; type: PropertyType; target_database_id?: string };

const TITLE_COLUMN = '"Name" is the title column, which every database has; give the property another name.';

/**
 * AI-7: the mutation that adds one property to `database`. The rules of DB-2 and DB-3 are the mutation's;
 * only what a person cannot get wrong in the app is checked here.
 */
function propertyMutation(db: DB, database: { id: string; title: string }, { name, type, target_database_id: target }: PropertyInput) {
  if (isTitleName(name)) throw new MutationError(400, TITLE_COLUMN);
  if (type !== "relation") {
    if (target !== undefined) throw new MutationError(400, "target_database_id goes only with type relation; leave it out or set type to relation.");
    return { type: "property.create", id: uuidv7(), databaseId: database.id, name, propertyType: type } satisfies Mutation;
  }
  if (target === undefined) {
    throw new MutationError(400, "A relation needs target_database_id, the id of an existing database; to link a new database to itself, create it first and then call add_property with its own id.");
  }
  liveDatabase(db, target);
  // DB-3: the counterpart is named after this database.
  if (isTitleName(displayTitle(database.title))) {
    throw new MutationError(400, 'The counterpart column would be called "Name", which is the title column; rename this database before adding a relation.');
  }
  return { type: "relation.create", id: uuidv7(), pairId: uuidv7(), databaseId: database.id, targetDatabaseId: target, name } satisfies Mutation;
}

/** What to do about the mutation's refusals of a new property: a taken name (for a relation also in the target database), or a full database. */
const propertyFix = (message: string) =>
  message.startsWith("The counterpart column")
    ? "rename this database, or ask a person to add the relation"
    : / already exists$| is not available$/.test(message)
      ? "choose another name"
      : "use an existing property, or ask a person to delete one";

export function createDatabase(w: Writer, input: { title: string; parent_id?: string | null; properties: PropertyInput[] }): string {
  const database = { id: uuidv7(), title: input.title };
  const properties = input.properties.map((p) => propertyMutation(w.db, database, p));
  apply(w, [{ type: "database.create", id: database.id, parentId: input.parent_id ?? null, title: input.title }, ...properties], (message, index) =>
    // Index 0 is the database itself (its parent); the properties follow in the order given.
    index === 0 ? `${message}.` : `Nothing was created, because of property ${index}: ${message}; ${propertyFix(message)}.`,
  );
  const added = input.properties.length ? ` with properties ${input.properties.map((p) => shown(p.name)).join(", ")}` : "";
  return `Created ${link(w.db, database.id)}${added}.`;
}

export function addProperty(w: Writer, input: { database_id: string } & PropertyInput): string {
  const database = liveDatabase(w.db, input.database_id);
  const mutation = propertyMutation(w.db, database, input);
  apply(w, [mutation], (message) => `${message}; ${propertyFix(message)}.`);
  const added = `Added ${quoted(input.name)} to ${link(w.db, database.id)}`;
  if (mutation.type !== "relation.create") return `${added}.`;
  const pair = listProperties(w.db, "ai", mutation.targetDatabaseId).find((p) => p.id === mutation.pairId)!;
  return `${added}, with the counterpart ${quoted(pair.name)} in ${link(w.db, mutation.targetDatabaseId)}.`;
}

export function renameProperty(w: Writer, input: { database_id: string; name: string; new_name: string }): string {
  const database = liveDatabase(w.db, input.database_id);
  const properties = listProperties(w.db, "ai", database.id);
  const property = findProperty(properties, input.name);
  if (!property) {
    if (isTitleName(input.name)) throw new MutationError(400, '"Name" is the title column and cannot be renamed; name one of the other properties.');
    throw unknownProperty(input.name, properties.map((p) => p.name));
  }
  if (isTitleName(input.new_name)) throw new MutationError(400, TITLE_COLUMN);
  apply(w, [{ type: "property.rename", id: property.id, name: input.new_name }], (message) => `${message}; choose another name.`);
  return `Renamed ${quoted(property.name)} to ${quoted(input.new_name)} in ${link(w.db, database.id)}.`;
}

export function renameOption(w: Writer, input: { database_id: string; property: string; name: string; new_name: string }): string {
  const database = liveDatabase(w.db, input.database_id);
  const properties = listProperties(w.db, "ai", database.id);
  const property = findProperty(properties, input.property);
  if (!property) throw unknownProperty(input.property, properties.map((p) => p.name));
  if (property.type !== "select") {
    const selects = properties.filter((p) => p.type === "select").map((p) => p.name);
    const rest = selects.length ? `use one of the select properties: ${listed(selects)}` : "this database has no select property";
    throw new MutationError(400, `${quoted(property.name)} is a ${property.type} property, and only select properties have options; ${rest}.`);
  }
  const options = property.options!.map((o) => o.name);
  const from = options.find((o) => o === input.name) ?? options.find((o) => sameName(o, input.name));
  if (from === undefined) {
    throw new MutationError(
      400,
      options.length
        ? `${quoted(input.name)} is not an option of ${quoted(property.name)}. Options: ${listed(options)}.`
        : `${quoted(property.name)} has no options yet; set a row's cell to a new value with update_row to create one.`,
    );
  }
  const to = input.new_name;
  const merged = mergeTarget(options, from, to);
  // Trashed rows count too: their cells change, and they show it when they are restored. AI-11: hidden rows change as well, but are not counted.
  const changed = from === to ? 0 : (w.db.prepare(`select count(*) from cell_values c join pages p on p.id = c.row_id where c.property_id = ? and c.text_value = ? ${visibleChildren("ai", "p")}`).pluck().get(property.id, from) as number);
  apply(w, [{ type: "select.renameOption", propertyId: property.id, from, to }]);
  return `Renamed option ${quoted(from)} to ${quoted(merged ?? to)} in ${quoted(property.name)}${merged === undefined ? "" : ", merging the two"}; ${changed} ${changed === 1 ? "row" : "rows"} changed.`;
}
