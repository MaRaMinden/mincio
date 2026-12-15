import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createApp } from "../src/server/app.ts";
import { createAuth } from "../src/server/auth.ts";
import { loadConfig } from "../src/server/config.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";
import { addUser } from "../src/server/users.ts";

export const ROOT = join(import.meta.dirname, "..");

/** A fresh, migrated suction instance in a temporary folder. */
export function setup(options: { clientDir?: string } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "suction-test-"));
  const config = loadConfig({ DATA_DIR: dataDir, PUBLIC_URL: "http://localhost:3000" });
  const db = openDatabase(dataDir);
  migrate(db, join(ROOT, "migrations"));
  const auth = createAuth(db, config);
  const app = createApp(db, auth, config, options.clientDir);
  return { dataDir, config, db, auth, app };
}

/** Signs in through the HTTP API and returns the raw response. */
export function signIn(app: ReturnType<typeof setup>["app"], email: string, password: string) {
  return app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ email, password }),
  });
}

/** The session cookie from a sign-in response, ready for a Cookie header. */
export function sessionCookie(response: Response): string {
  return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

/** A running suction server on a free port, with one signed-in user (AI-1, AI-2). */
export async function running(email = "ai@example.org") {
  const instance = setup();
  const password = await addUser(instance.auth, email, "Ada");
  const cookie = sessionCookie(await signIn(instance.app, email, password));
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: instance.app.fetch, port: 0 }, () => resolve(s));
  });
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  return {
    ...instance,
    email,
    password,
    cookie,
    origin,
    url: new URL(`${origin}/mcp`),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Running = Awaited<ReturnType<typeof running>>;

export const PUBLIC = "http://localhost:3000"; // PUBLIC_URL of the test instance
const REDIRECT = "http://localhost:8123/callback";

/** Calls a Better Auth endpoint on the running server, as the signed-in user unless told otherwise. */
export async function authApi(s: Running, path: string, init: { method?: string; json?: unknown; form?: Record<string, string>; cookie?: string | null } = {}) {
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
export async function createKey(s: Running, name = "test key") {
  const response = await authApi(s, "/api-key/create", { json: { name } });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as { id: string; key: string };
}

/** AI-2: the whole OAuth flow of a chat app: register, sign in (already done), consent, code, token. */
export async function oauthToken(s: Running) {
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
  const body = (await token.json()) as { access_token: string; refresh_token: string };
  return { accessToken: body.access_token, refreshToken: body.refresh_token, clientId: client_id };
}

