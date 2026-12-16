import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { accessHost, isMetadataClient } from "../src/client/oauth.ts";
import { authApi, createKey, oauthToken, PUBLIC, running, type Running } from "./helpers.ts";

const TOOLS = ["query_database", "read_page", "search"];

async function listTools(s: Running, bearer: string) {
  const client = new Client({ name: "mincio-test", version: "0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
    return (await client.listTools()).tools.map((t) => t.name).sort();
  } finally {
    await client.close();
  }
}

const mcpPost = (s: Running, headers: Record<string, string>) =>
  fetch(s.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

test("AI-2: with a read-only API key, the tool list contains only search, read_page and query_database", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s);
    assert.deepEqual(await listTools(s, key), TOOLS);
  } finally {
    await s.close();
  }
});

test("AI-2: with an OAuth token without write access, the tool list contains only search, read_page and query_database", async () => {
  const s = await running();
  try {
    const { accessToken } = await oauthToken(s);
    assert.deepEqual(await listTools(s, accessToken), TOOLS);
  } finally {
    await s.close();
  }
});

test("AI-2: a key is shown once; listing keys never returns it", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s, "laptop");
    const list = await authApi(s, "/api-key/list");
    const text = await list.text();
    assert.ok(text.includes("laptop"));
    assert.ok(!text.includes(key), "the list must not contain the key");
  } finally {
    await s.close();
  }
});

test("AI-2: a revoked API key gets status 401", async () => {
  const s = await running();
  try {
    const { id, key } = await createKey(s);
    assert.equal((await mcpPost(s, { authorization: `Bearer ${key}` })).status, 200);
    const revoke = await authApi(s, "/api-key/delete", { json: { keyId: id } });
    assert.equal(revoke.status, 200);
    assert.equal((await mcpPost(s, { authorization: `Bearer ${key}` })).status, 401);
  } finally {
    await s.close();
  }
});

test("AI-2: an app whose authorization was revoked gets status 401 on its next request", async () => {
  const s = await running();
  try {
    const { accessToken } = await oauthToken(s);
    assert.equal((await mcpPost(s, { authorization: `Bearer ${accessToken}` })).status, 200);
    const consents = await authApi(s, "/oauth2/get-consents");
    const list = (await consents.json()) as { id: string }[];
    assert.equal(list.length, 1);
    const revoke = await authApi(s, "/oauth2/delete-consent", { json: { id: list[0].id } });
    assert.equal(revoke.status, 200);
    assert.equal((await mcpPost(s, { authorization: `Bearer ${accessToken}` })).status, 401);
  } finally {
    await s.close();
  }
});

test("AI-2: an API key or OAuth token, even one allowed to write (AI-6), cannot use /api routes that change data", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s);
    const { key: writeKey } = await createKey(s, "writer", { write: true });
    const { accessToken } = await oauthToken(s);
    const { accessToken: writeToken } = await oauthToken(s, { scope: "openid offline_access write" });
    for (const bearer of [key, writeKey, accessToken, writeToken]) {
      const headers = { authorization: `Bearer ${bearer}`, "content-type": "application/json" };
      assert.equal((await fetch(`${s.origin}/api/pages`, { headers })).status, 401);
      const mutation = await fetch(`${s.origin}/api/mutations`, { method: "POST", headers, body: "{}" });
      assert.equal(mutation.status, 401);
    }
  } finally {
    await s.close();
  }
});

test("AI-2: /mcp without credentials answers 401 and points to the OAuth metadata", async () => {
  const s = await running();
  try {
    const response = await mcpPost(s, {});
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /resource_metadata=/);
    const metadata = await fetch(`${s.origin}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(metadata.status, 200);
    assert.equal(((await metadata.json()) as { resource: string }).resource, `${PUBLIC}/mcp`);
    const server = await fetch(`${s.origin}/.well-known/oauth-authorization-server/api/auth`);
    assert.equal(server.status, 200);
  } finally {
    await s.close();
  }
});

test("AI-2: a made-up bearer token gets status 401", async () => {
  const s = await running();
  try {
    assert.equal((await mcpPost(s, { authorization: "Bearer mincio_nonsense" })).status, 401);
    assert.equal((await mcpPost(s, { authorization: "Bearer not.a.jwt" })).status, 401);
  } finally {
    await s.close();
  }
});

test("AI-2: the consent page names the client_id URL's host for an app identified by a metadata document", () => {
  const clientId = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  assert.equal(isMetadataClient(clientId), true);
  assert.equal(accessHost(clientId, "https://evil.example/callback"), "claude.ai");
});

test("AI-2: the consent page names the redirect address's host for a self-registered app", () => {
  assert.equal(isMetadataClient("aBcD1234"), false);
  assert.equal(accessHost("aBcD1234", "https://evil.example/callback"), "evil.example");
  assert.equal(accessHost("aBcD1234", "http://localhost:8123/callback"), "localhost:8123");
  assert.equal(accessHost("aBcD1234", null), null);
  assert.equal(accessHost("aBcD1234", "not a url"), null);
});
