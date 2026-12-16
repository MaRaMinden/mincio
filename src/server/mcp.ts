import { createMcpHandler, McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { DB } from "./db.ts";
import { VERSION } from "./version.ts";
import { pageMarkdown, queryDatabaseMarkdown, ReadError, searchMarkdown, sliceText, topLevelMarkdown } from "./read.ts";

/**
 * AI-1: protocol revisions served at /mcp, newest first. Remove 2025-11-25 once
 * every AI app the team uses speaks 2026-07-28.
 */
export const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25"];

const FILTER_OPS = ["contains", "equals", "lt", "gt", "any_of", "relation_contains", "is_empty", "is_not_empty"] as const;

// AI-3: every error is one sentence that says what was wrong and how to fix it.
const QUERY = "query must be text of 1 to 200 characters; send a shorter or non-empty query.";
const LIMIT = "limit must be a whole number from 1 to 50; leave it out to get 10 hits.";
const DATABASE_ID = "database_id must be the id of a database; leave it out to search everything.";
const ID = "id must be the page id from a /p/<id> link; use search to find one.";
const OFFSET = "offset must be a whole number of 0 or more; leave it out to start at the beginning.";
const MAX_CHARS = "max_chars must be a whole number from 100 to 32000; leave it out for 8000.";

// Input schemas from AI-3's tool contract (SPEC.md). Every tool only reads (AI-2).
const searchInput = z.object({
  query: z.string({ error: QUERY }).min(1, { error: QUERY }).max(200, { error: QUERY }),
  limit: z.number({ error: LIMIT }).int({ error: LIMIT }).min(1, { error: LIMIT }).max(50, { error: LIMIT }).default(10),
  database_id: z.string({ error: DATABASE_ID }).optional().describe("Only rows of this database."),
});

const readPageInput = z.object({
  id: z.string({ error: ID }).optional().describe("Without an id: the top-level pages."),
  offset: z.number({ error: OFFSET }).int({ error: OFFSET }).min(0, { error: OFFSET }).default(0).describe("In characters."),
  max_chars: z.number({ error: MAX_CHARS }).int({ error: MAX_CHARS }).min(100, { error: MAX_CHARS }).max(32_000, { error: MAX_CHARS }).default(8_000),
});

const QUERY_DATABASE_ID = "database_id must be the id of a database from a /p/<id> link; use search to find one.";
const FILTERS = "filters must be a list of at most 20 {property, op, value} objects; send fewer filters.";
const SORT = "sort must be {property, direction} with direction asc or desc.";
const QUERY_LIMIT = "limit must be a whole number from 1 to 200; leave it out to get 50 rows.";

const queryDatabaseFields = {
  database_id: z.string({ error: QUERY_DATABASE_ID }).describe("The database's id, from a /p/<id> link."),
  sort: z
    .object({ property: z.string({ error: SORT }), direction: z.enum(["asc", "desc"], { error: SORT }) }, { error: SORT })
    .optional()
    .describe("Property name (or Name for the title) and direction."),
  limit: z.number({ error: QUERY_LIMIT }).int({ error: QUERY_LIMIT }).min(1, { error: QUERY_LIMIT }).max(200, { error: QUERY_LIMIT }).optional(),
  offset: z.number({ error: OFFSET }).int({ error: OFFSET }).min(0, { error: OFFSET }).default(0).describe("Rows to skip."),
};

/** What the tool list shows AI apps: each filter spelled out. */
const queryDatabaseInput = z.object({
  ...queryDatabaseFields,
  filters: z
    .array(z.object({ property: z.string(), op: z.enum(FILTER_OPS), value: z.unknown().optional() }))
    .default([])
    .describe(
      "All must match. Property is a property name. contains: text; equals, lt, gt: number; any_of: list of option names; relation_contains: a row id; is_empty, is_not_empty: no value.",
    ),
});

/** What the tool checks; the filters are checked one by one in read.ts, with their own messages. */
const queryDatabaseCheck = z.object({
  ...queryDatabaseFields,
  filters: z.array(z.unknown(), { error: FILTERS }).max(20, { error: FILTERS }).default([]),
});

/**
 * The schema as AI apps see it in the tool list, but without the SDK's own validation, whose
 * messages are not one plain sentence. Each tool validates its input itself (see `tool`).
 */
function advertised(schema: z.ZodType): StandardSchemaWithJSON<unknown, unknown> {
  const std = schema["~standard"] as unknown as StandardSchemaWithJSON<unknown, unknown>["~standard"];
  return { "~standard": { ...std, validate: (value: unknown) => ({ value }) } };
}

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

/** A tool handler: validates the input, runs `run`, and turns every failure into one sentence. */
function tool<S extends z.ZodType>(name: string, schema: S, run: (input: z.infer<S>) => string) {
  return (args: unknown) => {
    const parsed = schema.safeParse(args ?? {});
    if (!parsed.success) return toolError(parsed.error.issues[0]?.message ?? `The input of ${name} is not valid.`);
    try {
      return { content: [{ type: "text" as const, text: run(parsed.data) }] };
    } catch (error) {
      if (error instanceof ReadError) return toolError(error.message);
      // Never a stack trace to the AI app (AI-3); the server log has it.
      console.error(error);
      return toolError(`${name} failed because of an error on the server; try again later or tell the person who runs mincio.`);
    }
  };
}

function createServer(db: DB) {
  const server = new McpServer(
    { name: "mincio", version: VERSION },
    { supportedProtocolVersions: PROTOCOL_VERSIONS },
  );
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  server.registerTool(
    "search",
    {
      description:
        "Search pages, database rows and databases by text. Returns one Markdown line per hit, best first: link, kind, parent and a snippet.",
      inputSchema: advertised(searchInput),
      annotations: readOnly,
    },
    tool("search", searchInput, ({ query, limit, database_id }) => searchMarkdown(db, query, limit, database_id)),
  );
  server.registerTool(
    "read_page",
    {
      description:
        "Read a page, row or database as Markdown: YAML front matter, the body, then its sub-pages as links. Without an id: the top-level pages. Long pages are cut off; the last line then names the offset to read on from.",
      inputSchema: advertised(readPageInput),
      annotations: readOnly,
    },
    tool("read_page", readPageInput, ({ id, offset, max_chars }) =>
      sliceText(id === undefined ? topLevelMarkdown(db) : pageMarkdown(db, id), offset, max_chars),
    ),
  );
  server.registerTool(
    "query_database",
    {
      description:
        "List rows of a database as a Markdown table (id, Name, then the properties), filtered and sorted by property name. Relation cells list the linked titles. The last line says which rows of how many are shown; at most 200 rows per call; without a limit up to 50 rows, and fewer if the answer would pass 8,000 characters.",
      inputSchema: advertised(queryDatabaseInput),
      annotations: readOnly,
    },
    tool("query_database", queryDatabaseCheck, ({ database_id, filters, sort, limit, offset }) =>
      queryDatabaseMarkdown(db, { databaseId: database_id, filters, sort, limit, offset }),
    ),
  );
  return server;
}

/** The MCP endpoint: one fresh, stateless server per request, for both protocol revisions. */
export function createMcpEndpoint(db: DB) {
  return createMcpHandler(() => createServer(db), { legacy: "stateless" });
}
