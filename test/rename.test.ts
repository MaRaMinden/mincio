import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { authApi, ROOT, running, setup } from "./helpers.ts";

test("RENAME: the served page is titled mincio", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mincio-client-"));
  writeFileSync(join(dir, "index.html"), readFileSync(join(ROOT, "index.html")));
  const { app } = setup({ clientDir: dir });
  const html = await (await app.request("/")).text();
  assert.match(html, /<title>mincio<\/title>/);
});

test("RENAME: a new API key starts with mincio_", async () => {
  const s = await running();
  try {
    const res = await authApi(s, "/api-key/create", { json: { name: "rename" } });
    assert.equal(res.status, 200);
    const key = ((await res.json()) as { key: string }).key;
    assert.ok(key.startsWith("mincio_"), key);
  } finally {
    await s.close();
  }
});

test("RENAME: the MCP server is named mincio", async () => {
  const s = await running();
  try {
    const { Client } = await import("@modelcontextprotocol/client");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const c = new Client({ name: "mincio-test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { cookie: s.cookie } } }));
    assert.equal(c.getServerVersion()?.name, "mincio");
    await c.close();
  } finally {
    await s.close();
  }
});
