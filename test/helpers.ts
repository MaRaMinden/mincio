import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Mutation } from "../src/shared/pages.ts";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { serve } from "@hono/node-server";
import * as Y from "yjs";
import { ELEMENTS_VERSION } from "../src/shared/elements.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createApp } from "../src/server/app.ts";
import { createAuth } from "../src/server/auth.ts";
import { createCollab } from "../src/server/collab.ts";
import { createEvents } from "../src/server/events.ts";
import { loadConfig } from "../src/server/config.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";
import { addUser } from "../src/server/users.ts";

export const ROOT = join(import.meta.dirname, "..");

const tempDirs: string[] = [];
const openDbs: ReturnType<typeof openDatabase>[] = [];

// Every folder and database a test makes is removed when the test process ends (each file runs in its own process).
process.on("exit", () => {
  for (const db of openDbs) {
    try {
      db.close();
    } catch {}
  }
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** A temporary folder that is removed when the test process ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `mincio-test-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

/** A fresh, migrated mincio instance in a temporary folder. `from` is a database file to start from instead of an empty one; `env` adds settings. */
export function setup(options: { clientDir?: string; from?: string; env?: Record<string, string> } = {}) {
  const dataDir = tempDir("data");
  if (options.from) copyFileSync(options.from, join(dataDir, "mincio.db"));
  const config = loadConfig({ DATA_DIR: dataDir, PUBLIC_URL: "http://localhost:3000", ...options.env });
  const db = openDatabase(dataDir);
  openDbs.push(db);
  migrate(db, join(ROOT, "migrations"));
  const auth = createAuth(db, config);
  // The app and the page bodies share one Hocuspocus and one change-event hub, as in main.ts (AI-6).
  const events = createEvents();
  const collab = createCollab(db, auth, config, events);
  const app = createApp(db, auth, config, options.clientDir, { events, collab });
  return { dataDir, config, db, auth, app, events, collab };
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

const templates = new Map<string, { file: string; password: string; cookie: string; userId: string }>();

/**
 * A fresh instance with one signed-in user. Hashing a password costs about 300 ms, twice (add user, sign in), so the
 * first call per email in a test process does that once and keeps a copy of the database (user and session);
 * every later call starts from that copy.
 */
export async function signedIn(email = "user@example.org", name = "Test User") {
  const key = `${email}\n${name}`;
  let template = templates.get(key);
  if (!template) {
    const first = setup();
    const password = await addUser(first.auth, email, name);
    const cookie = sessionCookie(await signIn(first.app, email, password));
    const userId = (first.db.prepare(`select id from "user" where email = ?`).get(email) as { id: string }).id;
    const file = join(tempDir("template"), "mincio.db");
    first.db.prepare("vacuum into ?").run(file);
    template = { file, password, cookie, userId };
    templates.set(key, template);
  }
  const instance = setup({ from: template.file });
  const { cookie, userId } = template;
  const send = (m: Mutation) =>
    instance.app.request("/api/mutations", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(m) });
  const get = (path: string) => instance.app.request(path, { headers: { cookie } });
  return { ...instance, email, password: template.password, cookie, userId, send, get };
}

/** A running mincio server on a free port, with one signed-in user (AI-1, AI-2). */
export async function running(email = "ai@example.org") {
  const instance = await signedIn(email, "Ada");
  const { password, cookie } = instance;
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

/** AI-2: creates an API key in settings, as the user; AI-6: `write` ticks "Allow writing". */
export async function createKey(s: Running, name = "test key", { write = false } = {}) {
  const response = await authApi(s, "/api-key/create", { json: write ? { name, metadata: { write: true } } : { name } });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()) as { id: string; key: string };
}

/**
 * AI-2: the whole OAuth flow of a chat app: register, sign in (already done), consent, code, token.
 * AI-6: `scope` is what the app asks for; `accept` the scopes the user allows on the consent page (all when left out).
 */
export async function oauthToken(s: Running, { scope = "openid offline_access", accept }: { scope?: string; accept?: string } = {}) {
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
    scope,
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

  const consent = await authApi(s, "/oauth2/consent", { json: { accept: true, oauth_query: consentUrl.search.slice(1), ...(accept === undefined ? {} : { scope: accept }) } });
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


/** The scopes inside an OAuth access token (a JWT). */
export function tokenScopes(accessToken: string): string[] {
  const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString()) as { scope?: string };
  return (payload.scope ?? "").split(" ").filter(Boolean);
}

/** AI-1, AI-6: an MCP client on the running server, signed in with a bearer credential or the session cookie. */
export async function mcpClient(s: Running, credential: { bearer: string } | { cookie: string }) {
  const headers: Record<string, string> = "bearer" in credential ? { authorization: `Bearer ${credential.bearer}` } : { cookie: credential.cookie };
  const client = new Client({ name: "mincio-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers } }));
  return {
    tools: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    /** Calls a tool; a protocol error (such as an unknown tool) counts as an error too. */
    call: async (name: string, args: Record<string, unknown> = {}) => {
      try {
        const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
        return { isError: result.isError === true, text: result.content.map((c) => c.text ?? "").join("") };
      } catch (error) {
        return { isError: true, text: (error as Error).message };
      }
    },
    close: () => client.close(),
  };
}

/** How SQLite runs the last statement that `run` prepares on `db` (EXPLAIN QUERY PLAN), one line per step. */
export function queryPlan(db: ReturnType<typeof openDatabase>, run: () => unknown, ...params: unknown[]): string {
  const prepare = db.prepare;
  let sql = "";
  db.prepare = ((source: string) => prepare.call(db, (sql = source))) as typeof db.prepare;
  try {
    run();
  } finally {
    db.prepare = prepare;
  }
  return (db.prepare(`explain query plan ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail).join("\n");
}

/** Waits until `done` is true, at most 5 s. */
export const until = async (what: string, done: () => boolean) => {
  for (const end = Date.now() + 5000; !done(); await new Promise((r) => setTimeout(r, 10))) assert.ok(Date.now() < end, `timed out: ${what}`);
};

/** Types a paragraph at the end of a page body, as the editor stores it. */
export const typeParagraph = (doc: Y.Doc, text: string) => {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment("default").push([p]);
};

/** An instance with one page, listening on a free port; `open` opens the page's editor connection as a browser with `cookie` does. */
export async function openPage(email: string) {
  const s = await signedIn(email, "Lena");
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: s.app.fetch, port: 0 }, () => resolve(started));
  });
  server.on("upgrade", s.collab.upgrade);
  const id = uuidv7();
  assert.equal((await s.send({ type: "page.create", id, parentId: null, title: "Open" })).status, 200);
  const url = `ws://localhost:${(server.address() as AddressInfo).port}/api/collab`;
  const opened: { destroy(): void }[] = [];
  const open = async (cookie: string) => {
    class WithCookie extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { cookie, origin: "http://localhost:3000" } } as unknown as string[]);
      }
    }
    const websocketProvider = new HocuspocusProviderWebsocket({ url: `${url}?elements=${ELEMENTS_VERSION}`, WebSocketPolyfill: WithCookie });
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider, name: id, document });
    opened.push(provider, websocketProvider);
    provider.attach();
    await until("the page opens", () => provider.synced);
    const state = { closed: false };
    websocketProvider.on("close", () => (state.closed = true));
    return { document, state };
  };
  /** The page body as the server holds it now. */
  const body = () => s.collab.hocuspocus.documents.get(id)?.getXmlFragment("default").toString() ?? "";
  const close = () => {
    for (const o of opened) o.destroy();
    (server as unknown as { closeAllConnections(): void }).closeAllConnections();
    server.close();
  };
  return { ...s, id, url, open, body, close };
}
