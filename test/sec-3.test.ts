import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ACCESS_TOKEN_SECONDS } from "../src/server/auth.ts";
import { authApi, createKey, oauthToken, PUBLIC, running, type Running } from "./helpers.ts";

const mcpStatus = async (s: Running, token: string) =>
  (
    await fetch(s.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    })
  ).status;

const refresh = (s: Running, refreshToken: string, clientId: string) =>
  authApi(s, "/oauth2/token", {
    cookie: null,
    form: { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, resource: `${PUBLIC}/mcp` },
  });

test("SEC-3: the API key table holds no plain-text key", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s, "laptop");
    const rows = s.db.prepare("select * from apikey").all() as Record<string, unknown>[];
    assert.equal(rows.length, 1);
    for (const [column, value] of Object.entries(rows[0])) {
      assert.ok(!String(value).includes(key), `column ${column} must not hold the key`);
    }
    // Only the first characters are kept, to recognise a key in the list.
    assert.ok(String(rows[0].start).length < key.length / 4);
  } finally {
    await s.close();
  }
});

test("SEC-3: OAuth refresh tokens are stored hashed", async () => {
  const s = await running();
  try {
    const { refreshToken } = await oauthToken(s);
    const rows = s.db.prepare('select token from "oauthRefreshToken"').all() as { token: string }[];
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.token !== refreshToken && !row.token.includes(refreshToken)));
  } finally {
    await s.close();
  }
});

test("SEC-3: an OAuth access token lasts at most 15 minutes", async () => {
  const s = await running();
  try {
    const { accessToken } = await oauthToken(s);
    const claims = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString()) as { iat: number; exp: number };
    assert.equal(ACCESS_TOKEN_SECONDS, 15 * 60);
    assert.ok(claims.exp - claims.iat <= 15 * 60, "lifetime in seconds");
  } finally {
    await s.close();
  }
});

test("SEC-3: an expired access token gets status 401, and a refresh token gives a new one that works", async () => {
  const s = await running();
  try {
    const { accessToken, refreshToken, clientId } = await oauthToken(s);
    assert.equal(await mcpStatus(s, accessToken), 200);
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60 * 1000 });
    try {
      assert.equal(await mcpStatus(s, accessToken), 401, "16 minutes later");
      const response = await refresh(s, refreshToken, clientId);
      assert.equal(response.status, 200, await response.clone().text());
      const renewed = ((await response.json()) as { access_token: string }).access_token;
      assert.notEqual(renewed, accessToken);
      assert.equal(await mcpStatus(s, renewed), 200);
    } finally {
      mock.timers.reset();
    }
  } finally {
    await s.close();
  }
});

test("SEC-3: revoking an app also ends its refresh token", async () => {
  const s = await running();
  try {
    const { refreshToken, clientId } = await oauthToken(s);
    const consents = (await (await authApi(s, "/oauth2/get-consents")).json()) as { id: string }[];
    assert.equal((await authApi(s, "/oauth2/delete-consent", { json: { id: consents[0].id } })).status, 200);
    const response = await refresh(s, refreshToken, clientId);
    assert.equal(response.status, 400, "the refresh token no longer works");
    assert.equal(((await response.json()) as { error: string }).error, "invalid_grant");
  } finally {
    await s.close();
  }
});

test("SEC-3: revoking one app leaves another app's refresh token working", async () => {
  const s = await running();
  try {
    const first = await oauthToken(s);
    const second = await oauthToken(s);
    const consents = (await (await authApi(s, "/oauth2/get-consents")).json()) as { id: string; clientId: string }[];
    const ofFirst = consents.find((consent) => consent.clientId === first.clientId)!;
    await authApi(s, "/oauth2/delete-consent", { json: { id: ofFirst.id } });
    assert.equal((await refresh(s, second.refreshToken, second.clientId)).status, 200);
    assert.equal((await refresh(s, first.refreshToken, first.clientId)).status, 400);
  } finally {
    await s.close();
  }
});
