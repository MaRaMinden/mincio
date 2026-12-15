import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { running } from "./helpers.ts";

type Running = Awaited<ReturnType<typeof running>>;

const TOOLS = ["query_database", "read_page", "search"];
const PUBLIC = "http://localhost:3000"; // PUBLIC_URL of the test instance
const REDIRECT = "http://localhost:8123/callback";

/** Calls a Better Auth endpoint on the running server, as the signed-in user unless told otherwise. */
async function authApi(s: Running, path: string, init: { method?: string; json?: unknown; form?: Record<string, string>; cookie?: string | null } = {}) {
  const headers: Record<string, string> = { origin: PUBLIC };
  if (init.cookie !== null) headers.cookie = init.cookie ?? s.cookie;
  let body: string | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  }
  return fetch(`${s.origin}/api/auth${path}`, { method: init.method ?? (body ? "POST" : "GET"), headers, body, redirect: "manual" });
}

/** AI-2: creates an API key in settings, as the user. */
async function createKey(s: Running, name = "test key") {
  const response = await authApi(s, "/api-key/create", { json: { name } });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as { id: string; key: string };
}

/** AI-2: the whole OAuth flow of a chat app: register, sign in (already done), consent, code, token. */
async function oauthToken(s: Running) {
  const registration = await authApi(s, "/oauth2/register", {
    cookie: null,
    json: { client_name: "Test chat app", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
  });
  assert.equal(registration.status, 201, await registration.clone().text());
  const { client_id } = (await registration.json()) as { client_id: string };

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = new URLSearchParams({
    client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "openid offline_access",
    resource: `${PUBLIC}/mcp`,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
  });
  const toConsent = await authApi(s, `/oauth2/authorize?${authorize}`);
  assert.equal(toConsent.status, 200, await toConsent.clone().text());
  // A request that accepts JSON gets the redirect as {redirect: true, url}.
  const consentUrl = new URL(((await toConsent.json()) as { url: string }).url, PUBLIC);
  assert.equal(consentUrl.pathname, "/oauth/consent", "a signed-in user is sent to the consent page");

  const consent = await authApi(s, "/oauth2/consent", { json: { accept: true, oauth_query: consentUrl.search.slice(1) } });
  assert.equal(consent.status, 200, await consent.clone().text());
  const { url } = (await consent.json()) as { url: string };
  const code = new URL(url).searchParams.get("code");
  assert.ok(code, "the redirect carries a code");

  const token = await authApi(s, "/oauth2/token", {
    cookie: null,
    form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: `${PUBLIC}/mcp` },
  });
  assert.equal(token.status, 200, await token.clone().text());
  const body = (await token.json()) as { access_token: string };
  return { accessToken: body.access_token, clientId: client_id };
}

async function listTools(s: Running, bearer: string) {
  const client = new Client({ name: "suction-test", version: "0" });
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

test("AI-2: with an API key, the tool list contains only search, read_page and query_database", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s);
    assert.deepEqual(await listTools(s, key), TOOLS);
  } finally {
    await s.close();
  }
});

test("AI-2: with an OAuth token, the tool list contains only search, read_page and query_database", async () => {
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

test("AI-2: an API key or OAuth token cannot use /api routes, so it cannot change anything", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s);
    const { accessToken } = await oauthToken(s);
    for (const bearer of [key, accessToken]) {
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
    assert.equal((await mcpPost(s, { authorization: "Bearer suction_nonsense" })).status, 401);
    assert.equal((await mcpPost(s, { authorization: "Bearer not.a.jwt" })).status, 401);
  } finally {
    await s.close();
  }
});
