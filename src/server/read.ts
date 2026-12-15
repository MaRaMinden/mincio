import type { JSONContent } from "@tiptap/core";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { docToMarkdown } from "../shared/markdown.ts";
import { compareTitles, displayTitle } from "../shared/pages.ts";
import { BODY_FIELD } from "./collab.ts";
import type { DB } from "./db.ts";

/**
 * AI-3, AI-5: pages as Markdown for AI apps and scripts, and the text search behind the
 * `search` tool. Plain functions without MCP, so `GET /api/pages/<id>.md` (AI-5) returns
 * exactly what `read_page` returns, only without the length limit.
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
  return `[${displayTitle(title).replace(/[\\[\]]/g, "\\$&")}](/p/${id})`;
}

/** The body of a page (a Yjs update) as Markdown of PG-2 elements (PG-3). */
function bodyMarkdown(doc: Buffer | null): string {
  if (!doc) return "";
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, doc);
  const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment(BODY_FIELD)) as JSONContent;
  return docToMarkdown(json).trim();
}

/** The untrashed pages and databases directly below a page, or at the top level, alphabetically. */
function children(db: DB, parentId: string | null): { id: string; title: string; kind: Kind }[] {
  const rows = db
    .prepare(`select id, title, kind from pages where parent_id is ? and deleted_at is null and kind != 'row'`)
    .all(parentId) as { id: string; title: string; kind: Kind }[];
  return rows.sort(compareTitles);
}

const linkLine = (p: { id: string; title: string; kind: Kind }) => `- ${pageLink(p.id, p.title)}${p.kind === "database" ? " · database" : ""}`;

/**
 * AI-3 `read_page`, complete and untruncated: YAML front matter, the body as Markdown, then
 * the sub-pages as links. Throws a ReadError for a page that does not exist or is in the trash.
 */
export function pageMarkdown(db: DB, id: string): string {
  const page = db
    .prepare(
      `select p.id, p.kind, p.title, p.doc, p.deleted_at, p.updated_at, p.parent_id, parent.title as parent_title
       from pages p left join pages parent on parent.id = p.parent_id where p.id = ?`,
    )
    .get(id) as PageRecord | undefined;
  if (!page) throw new ReadError(404, `Page ${id} does not exist; use search or read_page without an id to find pages.`);
  if (page.deleted_at) throw new ReadError(404, `Page ${id} is in the trash; restore it in suction to read it.`);

  // JSON strings are valid YAML double-quoted strings, so any title is safe here.
  const front = [
    "---",
    `id: ${page.id}`,
    `title: ${JSON.stringify(displayTitle(page.title))}`,
    `kind: ${page.kind}`,
    `parent: ${page.parent_id ? JSON.stringify(pageLink(page.parent_id, page.parent_title ?? "")) : "null"}`,
    `updated: ${page.updated_at}`,
    // M2: a row's properties, and a database's properties with types and options and its row count, go here.
    "---",
  ].join("\n");
  const parts = [front];
  const body = bodyMarkdown(page.doc);
  if (body) parts.push(body);
  const subPages = children(db, page.id);
  if (subPages.length) parts.push(`Sub-pages:\n\n${subPages.map(linkLine).join("\n")}`);
  return parts.join("\n\n");
}

/** AI-3 `read_page` without an id: the top-level pages as links. */
export function topLevelMarkdown(db: DB): string {
  const pages = children(db, null);
  return pages.length ? `Top-level pages:\n\n${pages.map(linkLine).join("\n")}` : "There are no pages yet.";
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

/** Up to 200 characters of a page's text around the first match, on one line. */
function snippet(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET) return flat;
  const lower = flat.toLowerCase();
  const found = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0);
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

/**
 * AI-3 `search`: full-text hits in titles (weighted higher) and page text, best first (FTS5
 * ranking), as one Markdown line each. Every word of the query must match, also as the start
 * of a longer word. Pages in the trash never appear.
 */
export function searchMarkdown(db: DB, query: string, limit: number, databaseId?: string): string {
  if (databaseId !== undefined) {
    const database = db.prepare("select kind from pages where id = ? and deleted_at is null").get(databaseId) as { kind: Kind } | undefined;
    if (database?.kind !== "database") {
      throw new ReadError(404, `Database ${databaseId} does not exist; leave database_id out or find the database with search.`);
    }
  }
  const terms = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (!terms.length) return "No results.";
  const match = terms.map((t) => `"${t}"*`).join(" ");
  const hits = db
    .prepare(
      `select p.id, p.kind, p.title, p.plain_text as text, parent.title as parent_title, parent.id as parent_id
       from pages_fts f
       join pages p on p.id = f.id
       left join pages parent on parent.id = p.parent_id
       where pages_fts match ? and p.deleted_at is null
         ${databaseId !== undefined ? "and p.parent_id = ? and p.kind = 'row'" : ""}
       order by bm25(pages_fts, 0, 10, 1), p.title collate nocase, p.id
       limit ?`,
    )
    .all(...(databaseId !== undefined ? [match, databaseId, limit] : [match, limit])) as {
    id: string;
    kind: Kind;
    title: string;
    text: string;
    parent_id: string | null;
    parent_title: string | null;
  }[];
  if (!hits.length) return "No results.";
  return hits
    .map((h) => {
      const where = h.parent_id ? ` · in ${displayTitle(h.parent_title ?? "")}` : "";
      const text = snippet(h.text, terms);
      return `- ${pageLink(h.id, h.title)} · ${h.kind}${where}${text ? `: ${text}` : ""}`;
    })
    .join("\n");
}
