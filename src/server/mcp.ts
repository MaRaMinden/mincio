import { createMcpHandler, McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CREATABLE_TYPES, MAX_OPTION, MAX_PROPERTIES, MAX_PROPERTY_NAME } from "../shared/databases.ts";
import type { DB } from "./db.ts";
import { MutationError } from "./pages.ts";
import { VERSION } from "./version.ts";
import { pageMarkdown, queryDatabaseMarkdown, ReadError, searchMarkdown, sliceText, topLevelMarkdown } from "./read.ts";
import { addProperty, createDatabase, createPage, createRow, createRows, editPage, movePage, renameOption, renamePage, renameProperty, trashPage, updateRow, type BodyEdit, type ParseRow, type Writer } from "./write.ts";

/**
 * AI-1: protocol revisions served at /mcp, newest first. Remove 2025-11-25 once
 * every AI app the team uses speaks 2026-07-28.
 */
export const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25"];

const FILTER_OPS = ["contains", "equals", "lt", "gt", "before", "after", "any_of", "relation_contains", "is_empty", "is_not_empty"] as const;

// AI-3: every error is one sentence that says what was wrong and how to fix it.
const QUERY = "query must be text of 1 to 200 characters; send a shorter or non-empty query.";
const LIMIT = "limit must be a whole number from 1 to 50; leave it out to get 10 hits.";
const DATABASE_ID = "database_id must be the id of a database; leave it out to search everything.";
const ID = "id must be the page id from a /p/<id> link; use search to find one.";
const OFFSET = "offset must be a whole number of 0 or more; leave it out to start at the beginning.";
const MAX_CHARS = "max_chars must be a whole number from 100 to 32000; leave it out for 8000.";

// Input schemas from AI-3's tool contract (SPEC.md). These tools only read; the write tools (AI-6) are below.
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
      "All must match. Property is a property name. contains: text; lt, gt: number; equals: a number, or a date for date properties; before, after: a date (date properties only). A date is YYYY-MM-DD or relative to today: today, today+30, today-7. any_of: list of option names; relation_contains: a row id; is_empty, is_not_empty: no value.",
    ),
});

/** What the tool checks; the filters are checked one by one in read.ts, with their own messages. */
const queryDatabaseCheck = z.object({
  ...queryDatabaseFields,
  filters: z.array(z.unknown(), { error: FILTERS }).max(20, { error: FILTERS }).default([]),
});

// AI-6: the write tools' inputs (SPEC.md). Ids are page ids from /p/<id> links.
const TITLE = "title must be text of at most 500 characters.";
const MARKDOWN = "markdown must be text of 1 to 100000 characters; split a longer body over several edit_page calls with append.";
const PAGE_ID = "id must be the page id from a /p/<id> link; use search to find one.";
const PARENT_ID = "parent_id must be the id of a page from a /p/<id> link, or null for the top level.";
const CELLS = "cells must be an object of property name to value, such as {\"Status\": \"Lead\", \"Revenue\": 1200}.";
const MODE = "mode must be append, replace, replace_text or replace_section.";
const EDIT_MARKDOWN = "markdown must be text of at most 100000 characters; send an empty text to delete what the edit replaces.";
const FIND = "find must be text of 1 to 2000 characters; send the shortest piece of the body that occurs only once.";
const HEADING = "heading must be text of 1 to 2000 characters: the text of a heading in the body, without the # signs.";
const title = z.string({ error: TITLE }).max(500, { error: TITLE });
// Half an emoji (a lone surrogate, which JSON can carry) would read differently on the server and in browsers.
const HALF = "holds half of a character such as an emoji; send whole characters.";
const isWhole = (text: string) => !/\p{Surrogate}/u.test(text);
const markdown = z.string({ error: MARKDOWN }).min(1, { error: MARKDOWN }).max(100_000, { error: MARKDOWN }).refine(isWhole, { error: `markdown ${HALF}` });
const pageId = z.string({ error: PAGE_ID }).min(1, { error: PAGE_ID });
const cells = z.record(z.string(), z.unknown(), { error: CELLS }).describe(
  "Property name -> value. Text: a string; number: a number; select: an option name (a new name creates the option); date: YYYY-MM-DD; relation: a list of row ids of the linked database. null empties a cell. Name sets the title.",
);

const createPageInput = z.object({
  title,
  parent_id: z.string({ error: PARENT_ID }).nullable().optional().describe("The parent page; leave it out for the top level."),
  markdown: markdown.optional().describe("The body as Markdown."),
});
const rowFields = {
  title,
  cells: cells.optional(),
  markdown: markdown.optional().describe("The row's body as Markdown."),
};
const createRowInput = z.object({
  database_id: z.string({ error: QUERY_DATABASE_ID }).describe("The database's id, from a /p/<id> link."),
  ...rowFields,
});

// AI-10. The items are checked one by one in write.ts, so that an error can name the row.
const MAX_ROWS = 100;
const ROWS = `rows must be a list of 1 to ${MAX_ROWS} rows, each with a title and optionally cells and markdown; split more rows over several calls.`;
const rowInput = z.object(rowFields, { error: "a row is an object with title, and optionally cells and markdown." });
const rowList = <T extends z.ZodType>(item: T) => z.array(item, { error: ROWS }).min(1, { error: ROWS }).max(MAX_ROWS, { error: ROWS }).describe("The new rows, in the order they should have.");
/** What the tool list shows AI apps: each item spelled out. */
const createRowsInput = z.object({ database_id: createRowInput.shape.database_id, rows: rowList(rowInput) });
const createRowsCheck = z.object({ database_id: createRowInput.shape.database_id, rows: rowList(z.unknown()) });
const parseRow: ParseRow = (item) => {
  const parsed = rowInput.safeParse(item);
  return parsed.success ? { row: parsed.data } : { error: parsed.error.issues[0]?.message ?? "it is not a valid row." };
};
/** AI-6, AI-8. What each mode needs is checked in `editPageCheck`, with a sentence of its own. */
const editPageInput = z.object({
  id: pageId.describe("A page or row."),
  markdown: z.string({ error: EDIT_MARKDOWN }).max(100_000, { error: EDIT_MARKDOWN }).refine(isWhole, { error: `markdown ${HALF}` }).describe("The new Markdown. Empty only with replace_text and replace_section: it deletes the text or empties the section."),
  mode: z
    .enum(["append", "replace", "replace_text", "replace_section"], { error: MODE })
    .default("append")
    .describe("append: add to the end of the body. replace: swap the whole body. replace_text: replace the one place where find occurs. replace_section: replace everything under heading."),
  find: z.string({ error: FIND }).min(1, { error: FIND }).max(2000, { error: FIND }).refine(isWhole, { error: `find ${HALF}` }).optional()
    .describe("For replace_text: the text to replace, exactly as in read_page's Markdown, case included. It must occur exactly once in the body."),
  heading: z.string({ error: HEADING }).min(1, { error: HEADING }).max(2000, { error: HEADING }).optional()
    .describe("For replace_section: the text of the heading, without # signs. It must exist exactly once."),
});
const editPageCheck = editPageInput.transform((input, ctx): { id: string } & BodyEdit => {
  const { id, markdown, mode, find, heading } = input;
  const fail = (message: string) => {
    ctx.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  if (find !== undefined && mode !== "replace_text") return fail("find goes only with mode replace_text; set that mode or leave find out.");
  if (heading !== undefined && mode !== "replace_section") return fail("heading goes only with mode replace_section; set that mode or leave heading out.");
  if (mode === "replace_text") return find === undefined ? fail("mode replace_text needs find: the text to replace, as read_page shows it.") : { id, markdown, mode, find };
  if (mode === "replace_section") return heading === undefined ? fail("mode replace_section needs heading: the text of the heading whose section to replace.") : { id, markdown, mode, heading };
  return markdown ? { id, markdown, mode } : fail(MARKDOWN);
});
const updateRowInput = z.object({ id: pageId.describe("A database row."), cells: cells.describe("Only the named properties change.") });
const renamePageInput = z.object({ id: pageId.describe("A page, database or row."), title });
const movePageInput = z.object({
  id: pageId.describe("A page or database."),
  parent_id: z.string({ error: PARENT_ID }).nullable().describe("A page, or null for the top level."),
});
const trashPageInput = z.object({ id: pageId });

// AI-7: the schema tools' inputs.
const TYPES = [...CREATABLE_TYPES, "relation"] as const;
const PROPERTY_TYPE = `type must be ${CREATABLE_TYPES.join(", ")} or relation.`;
const PROPERTIES = `properties must be a list of at most ${MAX_PROPERTIES} {name, type} objects.`;
const TARGET = "target_database_id must be the id of a database from a /p/<id> link; use search to find one.";

/** The name of something that exists, to be matched ignoring case. */
const currentName = (field: string, max: number) => {
  const error = `${field} must be text of 1 to ${max} characters; send the name as read_page shows it.`;
  return z.string({ error }).trim().min(1, { error }).max(max, { error });
};
/** A name to be given: one line, as the app's input fields make them. */
const newName = (field: string, max: number) => {
  const error = `${field} must be one line of 1 to ${max} characters.`;
  return z
    .string({ error })
    .trim()
    .min(1, { error })
    .max(max, { error })
    .refine((name) => !/[\p{Cc}\u2028\u2029]/u.test(name), { error })
    .refine(isWhole, { error: `${field} ${HALF}` });
};

const propertyFields = {
  name: newName("name", MAX_PROPERTY_NAME),
  type: z.enum(TYPES, { error: PROPERTY_TYPE }),
  target_database_id: z.string({ error: TARGET }).optional().describe("Only for type relation: the database whose rows it links to."),
};
const databaseId = z.string({ error: QUERY_DATABASE_ID }).describe("The database's id, from a /p/<id> link.");
const createDatabaseInput = z.object({
  title,
  parent_id: z.string({ error: PARENT_ID }).nullable().optional().describe("The parent page; leave it out for the top level."),
  properties: z
    .array(z.object(propertyFields, { error: PROPERTIES }), { error: PROPERTIES })
    .max(MAX_PROPERTIES, { error: PROPERTIES })
    .default([])
    .describe("The columns, in order. Every database also has the title column Name, so leave that out."),
});
const addPropertyInput = z.object({ database_id: databaseId, ...propertyFields });
const renamePropertyInput = z.object({
  database_id: databaseId,
  name: currentName("name", MAX_PROPERTY_NAME).describe("The property's current name."),
  new_name: newName("new_name", MAX_PROPERTY_NAME),
});
const renameOptionInput = z.object({
  database_id: databaseId,
  property: currentName("property", MAX_PROPERTY_NAME).describe("The select property's name."),
  name: currentName("name", MAX_OPTION).describe("The option's current name."),
  new_name: newName("new_name", MAX_OPTION),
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
function tool<S extends z.ZodType>(name: string, schema: S, run: (input: z.infer<S>) => string | Promise<string>) {
  return async (args: unknown) => {
    const parsed = schema.safeParse(args ?? {});
    if (!parsed.success) return toolError(parsed.error.issues[0]?.message ?? `The input of ${name} is not valid.`);
    try {
      return { content: [{ type: "text" as const, text: await run(parsed.data) }] };
    } catch (error) {
      if (error instanceof ReadError || error instanceof MutationError) return toolError(error.message);
      // Never a stack trace to the AI app (AI-3); the server log has it.
      console.error(error);
      return toolError(`${name} failed because of an error on the server; try again later or tell the person who runs mincio.`);
    }
  };
}

function createServer(db: DB, writer: Writer | null) {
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
        "Read a page, row or database as Markdown: YAML front matter, the body, then its sub-pages and the pages that link to it as links. Without an id: the top-level pages. Long pages are cut off; the last line then names the offset to read on from.",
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
        "List rows of a database as a Markdown table (id, Name, then the properties), filtered and sorted by property name. Relation cells list the linked titles, date cells show YYYY-MM-DD; date filters take a day or a value relative to today (today, today+30, today-7). The last line says which rows of how many are shown; at most 200 rows per call; without a limit up to 50 rows, and fewer if the answer would pass 8,000 characters.",
      inputSchema: advertised(queryDatabaseInput),
      annotations: readOnly,
    },
    tool("query_database", queryDatabaseCheck, ({ database_id, filters, sort, limit, offset }) =>
      queryDatabaseMarkdown(db, { databaseId: database_id, filters, sort, limit, offset }),
    ),
  );
  if (writer) registerWriteTools(server, writer);
  return server;
}

/** AI-6, AI-7: the write tools, only for an API key or app the user allowed to write. */
function registerWriteTools(server: McpServer, w: Writer) {
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  const register = <S extends z.ZodType>(name: string, description: string, schema: S, run: (input: z.infer<S>) => string | Promise<string>, annotations = write, shown: z.ZodType = schema) =>
    server.registerTool(name, { description, inputSchema: advertised(shown), annotations }, tool(name, schema, run));
  register(
    "create_page",
    "Create a page, at the top level or under a page, with an optional Markdown body (headings, lists, tasks, code, links). Returns its link.",
    createPageInput,
    (input) => createPage(w, input),
  );
  register(
    "create_row",
    "Add a row to a database: its title, cells by property name, and an optional Markdown body. Use read_page on the database to see its properties.",
    createRowInput,
    (input) => createRow(w, input),
  );
  register(
    "create_rows",
    "Add up to 100 rows to a database in one call; use this instead of many create_row calls. Each row has a title, cells by property name and an optional Markdown body, as in create_row. If any row is invalid, nothing is created and the error names it. Relation cells can only name rows that exist before the call: to link rows of the same call, set those cells afterwards with update_row, using the ids in the answer. One call may be at most 4 MB in total; send long bodies in several calls.",
    createRowsCheck,
    (input) => createRows(w, input, parseRow),
    write,
    createRowsInput,
  );
  register(
    "edit_page",
    "Change the body of a page or row with Markdown. For a small change use replace_text (one piece of text, named by find) or replace_section (everything under a heading up to the next heading of the same or a higher level, its subsections included; the heading itself stays, so leave it out of markdown): the rest of the page stays untouched. append adds to the end (the default), replace swaps the whole body. People editing the page see the change at once.",
    editPageCheck,
    (input) => editPage(w, input),
    { ...write, destructiveHint: true },
    editPageInput,
  );
  register(
    "update_row",
    "Set cells of a database row by property name; properties not named stay as they are. Relation cells take the full list of linked row ids.",
    updateRowInput,
    (input) => updateRow(w, input),
    { ...write, idempotentHint: true },
  );
  register("rename_page", "Change the title of a page, database or row.", renamePageInput, (input) => renamePage(w, input), { ...write, idempotentHint: true });
  register(
    "move_page",
    "Move a page or database under another page, or to the top level with parent_id null. Rows stay in their database.",
    movePageInput,
    (input) => movePage(w, input),
    { ...write, idempotentHint: true },
  );
  register(
    "trash_page",
    "Move a page, database or row to the trash, with its sub-pages or rows. People can restore it there; nothing is deleted for good.",
    trashPageInput,
    (input) => trashPage(w, input),
    { ...write, destructiveHint: true, idempotentHint: true },
  );
  register(
    "create_database",
    "Create a database (a table), at the top level or under a page, with its columns: text, number, select, date, or relation (links to the rows of an existing database, which gets a column linking back). Select options appear when create_row or update_row use them. If any column is invalid, nothing is created.",
    createDatabaseInput,
    (input) => createDatabase(w, input),
  );
  register(
    "add_property",
    "Add a column to a database: text, number, select, date or relation. A relation also adds a column that links back to the target database. The type cannot be changed later.",
    addPropertyInput,
    (input) => addProperty(w, input),
  );
  register("rename_property", "Rename a column of a database. Its values stay.", renamePropertyInput, (input) => renameProperty(w, input));
  register(
    "rename_option",
    "Rename an option of a select property; every row that has it changes. If new_name is another option of that property (ignoring case), the two are merged: the old option disappears and its rows get the other one. Merging cannot be undone.",
    renameOptionInput,
    (input) => renameOption(w, input),
    { ...write, destructiveHint: true },
  );
}

/**
 * The MCP endpoint: one fresh, stateless server per request, for both protocol revisions.
 * AI-6: `writer` is set when the request's credential may write; then the server also has the write tools.
 */
export function mcpFetch(db: DB, request: Request, writer: Writer | null): Promise<Response> {
  return createMcpHandler(() => createServer(db, writer), { legacy: "stateless" }).fetch(request);
}
