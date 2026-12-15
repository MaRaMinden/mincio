import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import { running } from "./helpers.ts";

const TOOLS = ["query_database", "read_page", "search"];

async function listToolNames(mode: VersionNegotiationMode) {
  const { url, cookie, close } = await running();
  const client = new Client({ name: "suction-test", version: "0" }, { versionNegotiation: { mode } });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { cookie } } }));
    const { tools } = await client.listTools();
    return { version: client.getNegotiatedProtocolVersion(), names: tools.map((t) => t.name).sort() };
  } finally {
    await client.close();
    await close();
  }
}

test("AI-1: an SDK client on 2026-07-28 lists exactly search, read_page and query_database", async () => {
  const { version, names } = await listToolNames({ pin: "2026-07-28" });
  assert.equal(version, "2026-07-28");
  assert.deepEqual(names, TOOLS);
});

test("AI-1: an SDK client on 2025-11-25 lists exactly search, read_page and query_database", async () => {
  const { version, names } = await listToolNames("legacy");
  assert.equal(version, "2025-11-25");
  assert.deepEqual(names, TOOLS);
});
