import type { JSONContent } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { docToMarkdown } from "../shared/markdown.ts";
import { type Filter, isDateValue, MAX_TEXT, opsFor, type Property, type RowResponse, type RowsResponse, type Sort } from "../shared/databases.ts";
import { compareTitles, displayTitle, type SearchResult } from "../shared/pages.ts";
import { BODY_FIELD } from "./collab.ts";
import type { DB } from "./db.ts";
import { listProperties } from "./databases.ts";
import { canSee, isHidden, visibleChildren, visiblePages, type Reader } from "./hidden.ts";
import { getRow, listBacklinks, listRowsForAi, lookupTitles, MutationError } from "./pages.ts";

/**
 * AI-3, AI-5: pages as Markdown for AI apps and scripts, and the text search behind the
 * `search` tool. Plain functions without MCP, so `GET /api/pages/<id>.md` (AI-5) returns
 * exactly what `read_page` returns, only without the length limit.
 * AI-11: the reader is an AI unless a caller says otherwise, so a forgotten argument hides too much, never too little.
 */

/** A request that cannot be answered, with one sentence that says what was wrong and how to fix it (AI-3). */
export class ReadError extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

type Kind = "page" | "database" | "row";
type PageRecord = {
  id: string;
  kind: Kind;
  title: string;
  doc: Buffer | null;
  deleted_at: string | null;
  updated_at: string;
  parent_id: string | null;
  parent_title: string | null;
};

/** A Markdown link to a page: `[Title](/p/<id>)`. */
export function pageLink(id: string, title: string): string {
  return `[${markdownText(displayTitle(title))}](/p/${id})`;
}

/** A name a user typed, so that it cannot start or end a link in a Markdown answer. */
export function markdownText(text: string): string {
  return text.replace(/[\\[\]]/g, "\\$&");
}

/** The body of a page (a Yjs update) as Markdown of PG-2 elements (PG-3); DS-3 changes its links and images first. */
export function bodyMarkdown(doc: Buffer | null, change = (body: JSONContent) => body): string {
  if (!doc) return "";
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, doc);
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(BODY_FIELD)) as JSONContent;
  return docToMarkdown(change(json)).trim();
}

/** The untrashed pages and databases directly below a page, or at the top level, alphabetically. */
function children(db: DB, reader: Reader, parentId: string | null): { id: string; title: string; kind: Kind }[] {
  const rows = db
    .prepare(`select p.id, p.title, p.kind from pages p where p.parent_id is ? and p.deleted_at is null and p.kind != 'row' ${visibleChildren(reader, "p")}`)
    .all(parentId) as { id: string; title: string; kind: Kind }[];
  return rows.sort(compareTitles);
}

export const linkLine = (p: { id: string; title: string; kind: Kind }, link = pageLink) => `- ${link(p.id, p.title)}${p.kind === "database" ? " · database" : ""}`;

/**
 * AI-3 `read_page`, complete and untruncated: YAML front matter, the body as Markdown, then
 * the sub-pages and the pages that link to it (PG-7) as links. Throws a ReadError for a page that does not exist or is in the trash.
 */
export function pageMarkdown(db: DB, id: string, reader: Reader = "ai"): string {
  const page = db
    .prepare(
      `select p.id, p.kind, p.title, p.doc, p.deleted_at, p.updated_at, p.parent_id, parent.title as parent_title
       from pages p left join pages parent on parent.id = p.parent_id where p.id = ?`,
    )
    .get(id) as PageRecord | undefined;
  if (!page || !canSee(db, reader, id)) throw new ReadError(404, `Page ${id} does not exist; use search or read_page without an id to find pages.`);
  if (page.deleted_at) throw new ReadError(404, `Page ${id} is in the trash; restore it in mincio to read it.`);

  // JSON strings are valid YAML double-quoted strings, so any title is safe here.
  const front = [
    "---",
    `id: ${page.id}`,
    `title: ${JSON.stringify(displayTitle(page.title))}`,
    `kind: ${page.kind}`,
    `parent: ${page.parent_id ? JSON.stringify(pageLink(page.parent_id, page.parent_title ?? "")) : "null"}`,
    `updated: ${page.updated_at}`,
    ...(page.kind === "row" ? rowFrontMatter(db, reader, page.id) : page.kind === "database" ? databaseFrontMatter(db, reader, page.id) : []),
    "---",
  ].join("\n");
  const parts = [front];
  const body = bodyMarkdown(page.doc);
  if (body) parts.push(body);
  const subPages = children(db, reader, page.id);
  if (subPages.length) parts.push(`Sub-pages:\n\n${subPages.map((p) => linkLine(p)).join("\n")}`);
  parts.push(...linkedFrom(db, reader, page.id));
  return parts.join("\n\n");
}

/** PG-7: the "Linked from:" list of `read_page`, or nothing for a page without backlinks. */
function linkedFrom(db: DB, reader: Reader, id: string): string[] {
  const links = listBacklinks(db, reader, id);
  return links.length ? [`Linked from:\n\n${links.map((p) => linkLine(p)).join("\n")}`] : [];
}

const q = JSON.stringify;

function rowFrontMatter(db: DB, reader: Reader, id: string): string[] {
  const row = getRow(db, reader, id);
  return row ? cellLines(row) : ["properties: {}"];
}

/** AI-3: a row's property values as front matter lines (text and select as strings, number as a number or empty, relation as links). */
export function cellLines(row: Pick<RowResponse, "properties" | "cells" | "links">, link = pageLink): string[] {
  if (!row.properties.length) return ["properties: {}"];
  const lines = ["properties:"];
  for (const p of row.properties) {
    const key = `  ${q(p.name)}:`;
    const value = row.cells[p.id];
    if (p.type === "relation") {
      const links = row.links[p.id] ?? [];
      if (!links.length) lines.push(`${key} []`);
      else lines.push(key, ...links.map((l) => `    - ${q(link(l.id, l.title))}`));
    } else if (p.type === "number") lines.push(typeof value === "number" ? `${key} ${value}` : key);
    else lines.push(`${key} ${q(typeof value === "string" ? value : "")}`);
  }
  return lines;
}

/** AI-3: a database's properties with types and options, and the number of rows not in the trash. */
export function databaseFrontMatter(db: DB, reader: Reader, id: string, link = pageLink): string[] {
  const properties = listProperties(db, reader, id);
  const lines = properties.length ? ["properties:"] : ["properties: {}"];
  for (const p of properties) {
    lines.push(`  ${q(p.name)}:`, `    type: ${p.type}`);
    if (p.options) lines.push(`    options: [${p.options.map((o) => q(o.name)).join(", ")}]`);
    if (p.relation && canSee(db, reader, p.relation.targetDatabaseId)) lines.push(`    target: ${q(link(p.relation.targetDatabaseId, p.relation.targetTitle))}`);
  }
  const rows = db.prepare(`select count(*) from pages p where p.parent_id = ? and p.kind = 'row' and p.deleted_at is null ${visibleChildren(reader, "p")}`).pluck().get(id) as number;
  lines.push(`rows: ${rows}`);
  return lines;
}

/** AI-3 `read_page` without an id: the top-level pages as links. */
export function topLevelMarkdown(db: DB): string {
  const pages = children(db, "ai", null);
  return pages.length ? `Top-level pages:\n\n${pages.map((p) => linkLine(p)).join("\n")}` : "There are no pages yet.";
}

/**
 * AI-3: the part of `text` from `offset` that fits into `maxChars`, together with the last
 * line. When the text goes on, it ends at a line break where possible and the last line
 * names the offset to continue from; the whole answer never exceeds `maxChars`.
 */
export function sliceText(text: string, offset: number, maxChars: number): string {
  if (offset > 0 && offset >= text.length) {
    throw new ReadError(400, `offset ${offset} is past the end of the page, which has ${text.length} characters; use a smaller offset.`);
  }
  if (text.length - offset <= maxChars) return text.slice(offset);
  const continueLine = (next: number) => `\n\n(Cut off here; call read_page with offset ${next} to read on.)`;
  // The longest possible continue line, so the answer stays within maxChars whatever the offset.
  const room = maxChars - continueLine(text.length).length;
  let part = text.slice(offset, offset + room);
  const lineBreak = part.lastIndexOf("\n");
  if (lineBreak > room / 2) part = part.slice(0, lineBreak + 1);
  return part + continueLine(offset + part.length);
}

const SNIPPET = 200;

/** Lower case without accents, one character per character, so positions in it are positions in the text. */
const fold = (s: string) => Array.from(s, (c) => c.normalize("NFD").replace(/\p{M}/gu, "").slice(0, 1).toLowerCase() || c).join("");

/** Up to 200 characters of a page's text around the first match, on one line. */
function snippet(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET) return flat;
  const lower = fold(flat);
  const found = terms.map((t) => lower.indexOf(fold(t))).filter((i) => i >= 0);
  let start = found.length ? Math.max(0, Math.min(...found) - 60) : 0;
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    start = space >= 0 && space < start + 20 ? space + 1 : start;
  }
  const lead = start > 0 ? "…" : "";
  let part = flat.slice(start, start + SNIPPET - lead.length);
  if (start + part.length < flat.length) {
    part = part.slice(0, SNIPPET - lead.length - 1);
    const space = part.lastIndexOf(" ");
    if (space > part.length - 20) part = part.slice(0, space);
    part = `${part.trimEnd()}…`;
  }
  return lead + part;
}

export type SearchHit = { id: string; kind: Kind; title: string; parentId: string | null; parentTitle: string | null; snippet: string };

/** Hits in titles count ten times as much as hits in the text (FTS5; the lowest rank is the best). */
const RANK = "bm25(pages_fts, 0, 10, 1)";

/**
 * AI-11: the ids of an AI's hits for several words, best first. FTS5 weighs each word by the number of pages that hold it, hidden ones
 * included, so its order would tell which words hidden pages hold. Here every word weighs the same: a hit's rank for a word
 * counts as a share of the best rank for that word among the hits. For one word that would be FTS5's own order.
 */
function orderForAi(db: DB, words: string[], hits: { rowid: number; id: string }[]): string[] {
  const shares = new Map(hits.map((h) => [h.rowid, 0]));
  const rank = db.prepare(`select rowid, ${RANK} from pages_fts where pages_fts match ?`).raw();
  for (const word of new Set(words)) {
    const ranks = (rank.all(word) as [number, number][]).filter(([rowid]) => shares.has(rowid));
    const best = ranks.reduce((min, [, r]) => Math.min(min, r), 0);
    for (const [rowid, r] of ranks) shares.set(rowid, shares.get(rowid)! + r / best);
  }
  // Rounded, because the last digits of a share still differ with the word's weight.
  for (const [rowid, share] of shares) shares.set(rowid, Math.round(share * 1e6));
  return hits.sort((a, b) => shares.get(b.rowid)! - shares.get(a.rowid)!).map((h) => h.id);
}

/**
 * AI-3 `search`, SE-1: full-text hits in titles (weighted higher) and page text, best first (FTS5
 * ranking). Every word of the query must match, also as the start of a longer word. Pages in the
 * trash never appear, nor what is hidden from an AI (AI-11). Hits without text have an empty snippet.
 */
export function searchHits(db: DB, query: string, limit: number, databaseId?: string, reader: Reader = "ai"): SearchHit[] {
  const terms = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (!terms.length) return [];
  const words = terms.map((t) => `"${t}"*`);
  const matching = `pages_fts match ? and p.deleted_at is null ${visiblePages(reader, "p")}
         ${databaseId !== undefined ? "and p.parent_id = ? and p.kind = 'row'" : ""}`;
  const params = [words.join(" "), ...(databaseId !== undefined ? [databaseId] : [])];
  const byTitle = "p.title collate nocase, p.id";
  const select = `select p.id, p.kind, p.title, p.plain_text as text, parent.title as parent_title, parent.id as parent_id
       from pages_fts f
       join pages p on p.id = f.id
       left join pages parent on parent.id = p.parent_id`;
  type Hit = { id: string; kind: Kind; title: string; text: string; parent_id: string | null; parent_title: string | null };
  let hits: Hit[];
  if (reader === "ai" && words.length > 1) {
    const all = db.prepare(`select f.rowid, p.id from pages_fts f join pages p on p.id = f.id where ${matching} order by ${byTitle}`).all(...params) as { rowid: number; id: string }[];
    const hit = db.prepare(`${select} where f.rowid = (select id from pages_fts_map where page_id = ?)`);
    hits = orderForAi(db, words, all).slice(0, limit).map((id) => hit.get(id) as Hit);
  } else hits = db.prepare(`${select} where ${matching} order by ${RANK}, ${byTitle} limit ?`).all(...params, limit) as Hit[];
  return hits.map((h) => ({ id: h.id, kind: h.kind, title: h.title, parentId: h.parent_id, parentTitle: h.parent_title, snippet: snippet(h.text, terms) }));
}

/**
 * SE-1: the search box. Up to 10 title hits (`lookupTitles`), then up to 10 full-text hits
 * (`searchHits`) of pages not already listed as a title hit.
 */
export function searchBox(db: DB, query: string): SearchResult {
  if (!query.trim()) return { titles: [], text: [] };
  const titles = lookupTitles(db, query.trim());
  const listed = new Set(titles.map((h) => h.id));
  const text = searchHits(db, query, 10 + titles.length, undefined, "person")
    .filter((h) => !listed.has(h.id))
    .slice(0, 10)
    .map((h) => ({ id: h.id, kind: h.kind, title: h.title, parentTitle: h.parentTitle, snippet: h.snippet }));
  return { titles, text };
}

/** AI-3 `search`: the hits of `searchHits` as one Markdown line each. */
export function searchMarkdown(db: DB, query: string, limit: number, databaseId?: string): string {
  if (databaseId !== undefined) {
    const database = db.prepare("select kind from pages where id = ? and deleted_at is null").get(databaseId) as { kind: Kind } | undefined;
    if (database?.kind !== "database" || isHidden(db, databaseId)) {
      throw new ReadError(404, `Database ${databaseId} does not exist; leave database_id out or find the database with search.`);
    }
  }
  const hits = searchHits(db, query, limit, databaseId);
  if (!hits.length) return "No results.";
  return hits
    .map((h) => {
      const where = h.parentId ? ` · in ${displayTitle(h.parentTitle ?? "")}` : "";
      return `- ${pageLink(h.id, h.title)} · ${h.kind}${where}${h.snippet ? `: ${h.snippet}` : ""}`;
    })
    .join("\n");
}

const MAX_CELL = 200;
const FILTER_OPS = ["contains", "equals", "lt", "gt", "before", "after", "any_of", "relation_contains", "is_empty", "is_not_empty"];

/** "a, b or c" */
const orList = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}` : (items[0] ?? ""));

/** A table cell: one line, `|` escaped, at most 200 characters (cut off with "…") unless `max` says otherwise. */
function cell(text: string, max = MAX_CELL): string {
  const flat = text.replace(/\s*[\r\n]+\s*/g, " ").trim();
  return (flat.length > max ? `${flat.slice(0, max - 1)}…` : flat).replace(/\|/g, "\\|");
}

/** AI-3: the first two lines of a table of rows. */
export function tableHead(properties: Property[], max = MAX_CELL): string[] {
  const head = ["id", "Name", ...properties.map((p) => cell(p.name, max))];
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
}

/** AI-3: a row as a line of the table; `show` writes its name and its linked rows (DS-3: as links). */
export function tableLine(properties: Property[], row: RowsResponse["rows"][number], show = (_id: string, title: string) => displayTitle(title), max = MAX_CELL): string {
  const cells = properties.map((p) => {
    if (p.type === "relation") return cell((row.links[p.id] ?? []).map((l) => show(l.id, l.title)).join("; "), max);
    const value = row.cells[p.id];
    return value === undefined ? "" : cell(String(value), max);
  });
  return `| ${[row.id, cell(show(row.id, row.title), max), ...cells].join(" | ")} |`;
}

export type QueryInput = { databaseId: string; filters: unknown[]; sort?: { property: string; direction: "asc" | "desc" }; limit?: number; offset: number };

/** NF-5: without an explicit `limit`, a `query_database` answer is cut after this many characters. */
const DEFAULT_ROWS = 50;
const MAX_ANSWER = 8_000;

/**
 * AI-3 `query_database`: rows of a database as a Markdown table, through the same filter, sort and
 * paging code as the app (`rowsFor`). Property names are resolved to ids; every mistake is a ReadError.
 */
export function queryDatabaseMarkdown(db: DB, input: QueryInput): string {
  const { databaseId, offset } = input;
  const database = db.prepare("select kind, deleted_at from pages where id = ?").get(databaseId) as { kind: Kind; deleted_at: string | null } | undefined;
  if (database?.kind !== "database" || isHidden(db, databaseId)) throw new ReadError(404, `Database ${databaseId} does not exist; use search to find the database's id.`);
  if (database.deleted_at) throw new ReadError(404, `Database ${databaseId} is in the trash; restore it in mincio to query it.`);
  const properties = listProperties(db, "ai", databaseId);
  const byName = (name: string) => properties.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase());
  const unknown = (name: string) => new ReadError(400, `Unknown property '${name}'. Properties: ${["Name", ...properties.map((p) => p.name)].join(", ")}.`);

  const filters: Filter[] = input.filters.map((raw) => filterFor(db, byName, unknown, raw));

  let sort: Sort | undefined;
  if (input.sort) {
    const property = byName(input.sort.property);
    if (property?.type === "relation") {
      throw new ReadError(400, `The relation property '${property.name}' cannot be sorted; sort by Name or a text, number, select or date property.`);
    }
    if (property) sort = { property: property.id, direction: input.sort.direction };
    else if (input.sort.property.trim().toLowerCase() === "name") sort = { property: "title", direction: input.sort.direction };
    else throw unknown(input.sort.property);
  }

  let result;
  try {
    result = listRowsForAi(db, databaseId, { filters, sort, limit: input.limit ?? DEFAULT_ROWS, offset });
  } catch (error) {
    if (error instanceof MutationError) throw new ReadError(400, error.message);
    throw error;
  }
  if (!result) throw new ReadError(404, `Database ${databaseId} does not exist; use search to find the database's id.`);
  const { rows, total } = result;
  if (total === 0) return filters.length ? "No rows match the filters." : "The database has no rows.";
  if (offset >= total) throw new ReadError(400, `offset ${offset} is past the last row, which is row ${total}; use a smaller offset.`);

  const lines = tableHead(result.properties);
  const tail = (shown: number) => {
    const first = offset + 1;
    const last = offset + shown;
    return first === last ? `Row ${first} of ${total}.` : `Rows ${first}–${last} of ${total}.`;
  };
  let length = lines.join("\n").length;
  let shown = 0;
  for (const row of rows) {
    const line = tableLine(result.properties, row);
    // NF-5: without a limit, stop before the answer passes 8,000 characters (always keeping one row); the last line says where to go on.
    if (input.limit === undefined && shown > 0 && length + 1 + line.length + 2 + tail(shown + 1).length > MAX_ANSWER) break;
    lines.push(line);
    length += 1 + line.length;
    shown++;
  }
  lines.push("", tail(shown));
  return lines.join("\n");
}

/** One filter of `query_database`, with the property name and option names resolved; throws a ReadError saying what is wrong. */
function filterFor(
  db: DB,
  byName: (name: string) => Property | undefined,
  unknown: (name: string) => ReadError,
  raw: unknown,
): Filter {
  const f = raw as { property?: unknown; op?: unknown; value?: unknown } | null;
  if (typeof raw !== "object" || raw === null || typeof f?.property !== "string" || f.property === "" || typeof f.op !== "string") {
    throw new ReadError(400, "Each filter must be {property, op, value}; property is a property name.");
  }
  if (!FILTER_OPS.includes(f.op)) throw new ReadError(400, `op must be one of ${FILTER_OPS.join(", ")}.`);
  const op = f.op as Filter["op"];
  const property = byName(f.property);
  if (!property) {
    if (f.property.trim().toLowerCase() === "name") {
      throw new ReadError(400, "Name is the title and cannot be filtered; use search with database_id to find rows by title.");
    }
    throw unknown(f.property);
  }
  const ops = opsFor(property.type);
  if (!ops.includes(op)) {
    throw new ReadError(400, `The filter '${op}' does not fit the ${property.type} property '${property.name}'; use ${orList(ops)}.`);
  }
  const on = `The filter '${op}' on '${property.name}'`;
  const { value } = f;
  switch (op) {
    case "is_empty":
    case "is_not_empty":
      return { property: property.id, op };
    case "contains":
      if (typeof value !== "string" || value === "" || value.length > MAX_TEXT) {
        throw new ReadError(400, `${on} needs text of 1 to ${MAX_TEXT} characters as its value.`);
      }
      return { property: property.id, op, value };
    case "equals":
    case "lt":
    case "gt":
    case "before":
    case "after":
      if (property.type === "date") {
        if (typeof value !== "string" || !isDateValue(value)) {
          throw new ReadError(400, `${on} needs a date as YYYY-MM-DD, today, today+N or today-N as its value.`);
        }
        return { property: property.id, op: op as "equals" | "before" | "after", value };
      }
      if (typeof value !== "number" || !Number.isFinite(value)) throw new ReadError(400, `${on} needs a number as its value.`);
      return { property: property.id, op: op as "equals" | "lt" | "gt", value };
    case "any_of": {
      if (!Array.isArray(value) || value.length < 1 || value.length > 100 || value.some((v) => typeof v !== "string")) {
        throw new ReadError(400, `${on} needs a list of 1 to 100 option names as its value.`);
      }
      const names = (property.options ?? []).map((o) => o.name);
      const resolved = (value as string[]).map((v) => {
        const name = names.find((n) => n.toLowerCase() === v.trim().toLowerCase());
        if (name === undefined) throw new ReadError(400, `Unknown option '${v}' of '${property.name}'. Options: ${names.join(", ")}.`);
        return name;
      });
      return { property: property.id, op, value: resolved };
    }
    case "relation_contains": {
      const target = property.relation!;
      // AI-11: a hidden database is not named, and none of its rows can be asked for.
      if (isHidden(db, target.targetDatabaseId)) {
        throw new ReadError(400, `The filter '${op}' is not available on '${property.name}'; use is_empty or is_not_empty.`);
      }
      if (typeof value !== "string" || value === "") {
        throw new ReadError(400, `${on} needs the id of a row of ${target.targetTitle} as its value.`);
      }
      const isRow = db.prepare("select 1 from pages where id = ? and kind = 'row' and parent_id = ?").get(value, target.targetDatabaseId);
      if (!isRow || isHidden(db, value)) {
        throw new ReadError(400, `Row ${value} is not a row of ${target.targetTitle}; use query_database on ${target.targetTitle} to find its id.`);
      }
      return { property: property.id, op, value };
    }
  }
}
