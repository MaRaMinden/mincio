import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from "@modelcontextprotocol/client";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

const TOOLS = ["query_database", "read_page", "search"];

/** A running suction server and a session cookie (AI-2 adds API keys and OAuth tokens). */
async function running() {
  const { app, auth } = setup();
  const password = await addUser(auth, "ai@example.org", "Ada");
  const cookie = sessionCookie(await signIn(app, "ai@example.org", password));
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0 }, () => resolve(s));
  });
  const url = new URL(`http://localhost:${(server.address() as AddressInfo).port}/mcp`);
  return { url, cookie, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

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
