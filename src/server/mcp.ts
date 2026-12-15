import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * AI-1: protocol revisions served at /mcp, newest first. Remove 2025-11-25 once
 * every AI app the team uses speaks 2026-07-28.
 */
export const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25"];

const FILTER_OPS = ["contains", "equals", "lt", "gt", "any_of", "relation_contains", "is_empty", "is_not_empty"] as const;

// Input schemas from AI-3's tool contract (SPEC.md). Every tool only reads (AI-2).
const searchInput = z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(10),
  database_id: z.string().optional().describe("Only rows of this database."),
});

const readPageInput = z.object({
  id: z.string().optional().describe("Without an id: the top-level pages."),
  offset: z.number().int().min(0).default(0).describe("In characters."),
  max_chars: z.number().int().min(1).max(32_000).default(8_000),
});

const queryDatabaseInput = z.object({
  database_id: z.string(),
  filters: z
    .array(z.object({ property: z.string(), op: z.enum(FILTER_OPS), value: z.unknown().optional() }))
    .default([]),
  sort: z.object({ property: z.string(), direction: z.enum(["asc", "desc"]) }).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

/** Until AI-3: a tool error that says the tool exists but does not work yet. */
const notYet = (tool: string) => () => ({
  isError: true,
  content: [{ type: "text" as const, text: `${tool} is not available yet.` }],
});

function createServer() {
  const server = new McpServer(
    { name: "suction", version: "0.0.0" },
    { supportedProtocolVersions: PROTOCOL_VERSIONS },
  );
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  server.registerTool(
    "search",
    { description: "Search pages, database rows and databases by text.", inputSchema: searchInput, annotations: readOnly },
    notYet("search"),
  );
  server.registerTool(
    "read_page",
    { description: "Read a page, row or database as Markdown.", inputSchema: readPageInput, annotations: readOnly },
    notYet("read_page"),
  );
  server.registerTool(
    "query_database",
    { description: "List rows of a database as a Markdown table.", inputSchema: queryDatabaseInput, annotations: readOnly },
    notYet("query_database"),
  );
  return server;
}

/** The MCP endpoint: one fresh, stateless server per request, for both protocol revisions. */
export function createMcpEndpoint() {
  return createMcpHandler(createServer, { legacy: "stateless" });
}
