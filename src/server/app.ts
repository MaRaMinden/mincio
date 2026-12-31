import { existsSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { requireMcpAuth } from "@better-auth/mcp";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { IMAGE_LIMIT_MESSAGE, imageType, MAX_IMAGE_BYTES } from "../shared/files.ts";
import { Mutation } from "../shared/pages.ts";
import { FiltersSchema, SortSchema, type Filter, type Sort } from "../shared/databases.ts";
import { listViews } from "./views.ts";
import { API_KEY_PREFIX, WRITE_SCOPE, type Auth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";
import { readFile, storeFile } from "./files.ts";
import { createCollab } from "./collab.ts";
import { sessionCheck } from "./sessions.ts";
import { createEvents, type ChangeEvent } from "./events.ts";
import type { Reader } from "./hidden.ts";
import { mcpFetch } from "./mcp.ts";
import { gitSha, VERSION } from "./version.ts";
import { pageMarkdown, ReadError, searchBox } from "./read.ts";
import { applyMutation, getRow, listBacklinks, listRows, listTrash, listTree, lookupTitles, MutationError, pageStatus } from "./pages.ts";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type User = { id: string; email: string; name: string };

/**
 * How a request proved who it is. Only a session may use the /api routes that change data. AI-6: an API key
 * or OAuth token may change data only through the MCP write tools, and only if `write` (the user allowed it
 * for that key or app); `name` is the key's or app's name for the AI marker.
 */
type Principal = { user: User; via: "session" | "api-key" | "oauth"; write: boolean; name: string | null; sessionId: string | null };

type Env = {
  Variables: {
    user: User;
    sessionId: string | null;
    /** AI-11: an API key on an /api route is an AI: it gets nothing that is hidden from AI. */
    reader: Reader;
  };
};

/** Routes that answer without a session. Every other /api route needs one (AC-3). */
export const PUBLIC_API_ROUTES = ["/api/auth/*", "/api/config"];

/** True when `path` is one of PUBLIC_API_ROUTES; a trailing `/*` matches everything below that prefix. */
export function isPublicApiRoute(path: string): boolean {
  return PUBLIC_API_ROUTES.some((route) => (route.endsWith("/*") ? path.startsWith(route.slice(0, -1)) : path === route));
}

/**
 * The only /api routes that also accept a personal API key (AI-5): read-only GETs.
 * Every other /api route needs a session, so a key can never change data (AI-2).
 */
const API_KEY_ROUTES: { method: string; path: RegExp }[] = [{ method: "GET", path: /^\/api\/pages\/[^/]+\.md$/ }];

const SECURITY_HEADERS = {
  // SEC-2: no inline scripts; styles may be inline because the editor and the design use style attributes.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

/** The change events and page bodies the app shares with the WebSocket server (main.ts). */
type Services = { events: ReturnType<typeof createEvents>; collab: ReturnType<typeof createCollab> };

/**
 * `clientDir` is the built client (dist/client): when it exists it is served at the end of the route
 * list, with index.html for every unknown GET so the React router can handle the path. The headers
 * middleware above wraps these responses too, so every HTML response carries the policy (SEC-2).
 */
export function createApp(db: DB, auth: Auth, config: Config, clientDir?: string, services?: Services) {
  const app = new Hono<Env>();
  const events = services?.events ?? createEvents();
  const collab = services?.collab ?? createCollab(db, auth, config, events);

  const mcpResource = `${config.publicUrl}/mcp`;
  const findUser = db.prepare('select id, email, name from "user" where id = ?');
  const hasConsent = db.prepare('select 1 from "oauthConsent" where "userId" = ? and "clientId" = ?');
  const sessionIsLive = sessionCheck(db);
  const clientName = db.prepare('select name from "oauthClient" where "clientId" = ?').pluck();

  /**
   * Verifies an OAuth access token for /mcp. Its response is a 401 or 403 with the RFC 9728
   * WWW-Authenticate header, so AI apps can find the sign-in; the handler runs only for a valid token.
   * A token stays valid until it expires, so the user's consent (settings, "Connected apps") is checked too.
   */
  const oauthGate = requireMcpAuth(
    auth,
    (_request, claims) => {
      const known = typeof claims.sub === "string" && typeof claims.azp === "string" && hasConsent.get(claims.sub, claims.azp);
      if (!known) return Response.json({ error: "This app's access was revoked" }, { status: 401 });
      return Response.json({ sub: claims.sub, azp: claims.azp, scope: typeof claims.scope === "string" ? claims.scope : "" });
    },
    { resource: mcpResource },
  );

  /** AC-3: the one place credentials are checked, for /api and /mcp. */
  async function authenticate(request: Request): Promise<Principal | null> {
    const { headers } = request;
    const session = await auth.api.getSession({ headers });
    // A browser session at /mcp only reads (AI-6): writes need a key or app the user allowed to write.
    if (session) return { user: { id: session.user.id, email: session.user.email, name: session.user.name }, via: "session", write: false, name: null, sessionId: session.session.id };

    const bearer = headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!bearer) return null;
    let userId: string | null = null;
    let via: Principal["via"];
    let write = false;
    let name: string | null = null;
    if (bearer.startsWith(API_KEY_PREFIX)) {
      // AI-2: a personal API key. A revoked key no longer exists, so it fails on the next request.
      via = "api-key";
      const result = await auth.api.verifyApiKey({ body: { key: bearer } }).catch(() => null);
      if (result?.valid && result.key) {
        userId = result.key.referenceId;
        // AI-6: set once when the key was made ("Allow writing"); only the server can set permissions.
        write = (result.key.permissions as Record<string, string[]> | null)?.workspace?.includes("write") ?? false;
        name = result.key.name || "API key";
      }
    } else {
      // AI-2: an OAuth access token issued to an AI app the user approved.
      via = "oauth";
      const response = await oauthGate(request);
      if (response.ok) {
        const claims = (await response.json()) as { sub: string; azp: string; scope: string };
        userId = claims.sub;
        // AI-6: the token has the write scope only if the user ticked "Also allow changes".
        write = claims.scope.split(" ").includes(WRITE_SCOPE);
        name = (clientName.get(claims.azp) as string | null | undefined) || "AI app";
      }
    }
    const user = userId ? (findUser.get(userId) as User | undefined) : undefined;
    return user ? { user, via, write, name, sessionId: null } : null;
  }

  app.use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  });

  // REL-1: answers 503 when the database cannot be queried.
  app.get("/health", (c) => {
    let ok = true;
    try {
      db.prepare("select 1").get();
    } catch (error) {
      console.error("Health check: the database query failed", error);
      ok = false;
    }
    return c.json({ ok, version: VERSION, sha: gitSha() }, ok ? 200 : 503);
  });

  // Sign-in, sign-out and OIDC callbacks are handled by Better Auth.
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  // AI-2: OAuth discovery for AI apps (RFC 8414 and RFC 9728), answered by Better Auth.
  app.on(["GET", "HEAD"], "/.well-known/*", (c) => auth.handler(c.req.raw));

  // Tells the sign-in page whether to show the Authentik button.
  app.get("/api/config", (c) => c.json({ oidc: config.oidc !== null }));

  // AC-3: everything else under /api needs a valid session. OAuth tokens are for /mcp only and API keys
  // for /mcp and the routes in API_KEY_ROUTES (AI-2, AI-5), so no AI credential can reach a route that changes data.
  app.use("/api/*", async (c, next) => {
    if (isPublicApiRoute(c.req.path)) return next();
    const principal = await authenticate(c.req.raw);
    const keyAllowed = API_KEY_ROUTES.some((r) => r.method === c.req.method && r.path.test(c.req.path));
    if (principal?.via !== "session" && !(keyAllowed && principal?.via === "api-key")) return c.json({ error: "Not signed in" }, 401);
    c.set("user", principal.user);
    c.set("sessionId", principal.sessionId);
    c.set("reader", principal.via === "session" ? "person" : "ai");
    await next();
  });

  // AI-1: MCP over Streamable HTTP: the read tools (AI-3), and the write tools for a key or app allowed to write (AI-6).
  app.all("/mcp", async (c) => {
    const principal = await authenticate(c.req.raw);
    if (principal) {
      const writer =
        principal.write && principal.name
          ? { db, hocuspocus: collab.hocuspocus, emit: events.emit, userId: principal.user.id, aiName: principal.name }
          : null;
      return mcpFetch(db, c.req.raw, writer);
    }
    // Not signed in: the answer names where to sign in (WWW-Authenticate), or says the token is bad.
    const challenge = await oauthGate(c.req.raw);
    // Same body as everywhere else (AC-3: no data), with the challenge's status and headers.
    const headers = new Headers(challenge.ok ? undefined : challenge.headers);
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ error: "Not signed in" }), { status: challenge.ok ? 401 : challenge.status, headers });
  });

  app.get("/api/me", (c) => c.json(c.get("user")));

  // PG-1: the page tree for the sidebar.
  app.get("/api/pages", (c) => c.json({ pages: listTree(db) }));

  // PG-4: the @-list.
  // SE-1: the search box. Title hits first, then full-text hits that are not already listed.
  app.get("/api/search", (c) => c.json(searchBox(db, c.req.query("q") ?? "")));
  app.get("/api/titles", (c) => c.json({ hits: lookupTitles(db, c.req.query("q") ?? "", c.req.query("exclude") || undefined) }));

  // PG-4: what a link to a page finds: open, in the trash (with what to restore), or gone.
  app.get("/api/pages/:id", (c) => {
    // AI-5: `<id>.md` is the page as Markdown, the complete read_page output (for a session with what is hidden from AI, AI-11).
    const markdownId = c.req.param("id").match(/^(.+)\.md$/)?.[1];
    if (markdownId) {
      try {
        return c.body(pageMarkdown(db, markdownId, c.get("reader")), 200, { "Content-Type": "text/markdown; charset=utf-8" });
      } catch (error) {
        if (error instanceof ReadError) return c.json({ error: error.message }, error.status);
        throw error;
      }
    }
    const status = pageStatus(db, c.req.param("id"));
    return status ? c.json(status) : c.json({ error: "Page not found" }, 404);
  });

  // PG-7: the "Linked from" list of a page, row or database.
  app.get("/api/pages/:id/backlinks", (c) => c.json(listBacklinks(db, "person", c.req.param("id"))));

  // DB-1: a database's rows for the table, and a row for its page.
  app.get("/api/databases/:id/rows", (c) => {
    // DB-7: `limit` (at least 1) and `offset` (at least 0) are whole numbers; the table itself loads all rows.
    const whole = (name: string, min: number) => {
      const raw = c.req.query(name);
      if (raw === undefined) return undefined;
      return /^\d+$/.test(raw) && Number(raw) >= min ? Number(raw) : null;
    };
    const limit = whole("limit", 1);
    const offset = whole("offset", 0);
    if (limit === null) return c.json({ error: "limit must be a whole number of at least 1." }, 400);
    if (offset === null) return c.json({ error: "offset must be a whole number of at least 0." }, 400);
    // DB-4: filters are a read-only query: `?filters=` holds a JSON list of filters.
    let filters: Filter[] = [];
    const raw = c.req.query("filters");
    if (raw !== undefined) {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return c.json({ error: "The filters are not valid JSON." }, 400);
      }
      const parsed = FiltersSchema.safeParse(json);
      if (!parsed.success) return c.json({ error: "The filters are not a list of {property, op, value}." }, 400);
      filters = parsed.data;
    }
    // DB-5: `?sort=` holds one JSON {property, direction}.
    let sort: Sort | null = null;
    const rawSort = c.req.query("sort");
    if (rawSort !== undefined) {
      let json: unknown;
      try {
        json = JSON.parse(rawSort);
      } catch {
        return c.json({ error: "The sort is not valid JSON." }, 400);
      }
      const parsed = SortSchema.safeParse(json);
      if (!parsed.success) return c.json({ error: "The sort is not {property, direction: asc|desc}." }, 400);
      sort = parsed.data;
    }
    let rows;
    try {
      rows = listRows(db, c.req.param("id"), { filters, sort, limit, offset });
    } catch (e) {
      if (e instanceof MutationError) return c.json({ error: e.message }, 400);
      throw e;
    }
    return rows ? c.json(rows) : c.json({ error: "Database not found" }, 404);
  });
  // DB-6: a database's saved views, without what no longer fits its properties.
  app.get("/api/databases/:id/views", (c) => {
    const views = listViews(db, c.req.param("id"));
    return views ? c.json(views) : c.json({ error: "Database not found" }, 404);
  });
  app.get("/api/rows/:id", (c) => {
    const row = getRow(db, "person", c.req.param("id"));
    return row ? c.json(row) : c.json({ error: "Row not found" }, 404);
  });

  // PG-6: the trash view.
  app.get("/api/trash", (c) => c.json({ pages: listTrash(db) }));

  // PG-5: an image upload. The bytes go straight in the body, not through the mutation queue, but the
  // client still makes the id and a repeated upload changes nothing (CO-4). The type comes from the bytes.
  app.put("/api/files/:id", async (c) => {
    if (!UUIDV7.test(c.req.param("id"))) return c.json({ error: "This image id is not valid." }, 400);
    const declared = Number(c.req.header("content-length"));
    if (declared > MAX_IMAGE_BYTES) return c.json({ error: IMAGE_LIMIT_MESSAGE }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) return c.json({ error: IMAGE_LIMIT_MESSAGE }, 413);
    const mime = imageType(bytes);
    if (!mime) return c.json({ error: IMAGE_LIMIT_MESSAGE }, 400);
    storeFile(db, c.req.param("id"), bytes, mime, c.get("user").id);
    return c.json({ ok: true });
  });

  // PG-5: serves an image to a signed-in user (AC-3).
  app.get("/files/:id", async (c) => {
    // Like /api: only a browser session, not an AI key or token (AI-2).
    if ((await authenticate(c.req.raw))?.via !== "session") return c.json({ error: "Not signed in" }, 401);
    const file = UUIDV7.test(c.req.param("id")) ? readFile(db, c.req.param("id")) : undefined;
    if (!file) return c.json({ error: "Image not found" }, 404);
    return c.body(new Uint8Array(file.data), 200, {
      "Content-Type": file.mime,
      // Ids are never reused and an image never changes.
      "Cache-Control": "private, max-age=31536000, immutable",
    });
  });

  // CO-4: the one endpoint for database changes; the client's mutation queue sends one mutation at a time.
  app.post("/api/mutations", async (c) => {
    const parsed = Mutation.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "This change is not valid." }, 400);
    try {
      const emitted = new Map<string, ChangeEvent>();
      for (const event of applyMutation(db, parsed.data, c.get("user").id)) emitted.set(JSON.stringify(event), event);
      for (const event of emitted.values()) events.emit(event);
    } catch (error) {
      if (error instanceof MutationError) return c.json({ error: error.message }, error.status);
      throw error;
    }
    return c.json({ ok: true });
  });

  // Change events: one stream per open browser; each event names what to reload.
  // AC-1: the stream ends with its session, which is checked before anything is sent.
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: ChangeEvent[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = events.subscribe((event) => {
        queue.push(event);
        wake?.();
      });
      stream.onAbort(() => {
        unsubscribe();
        wake?.();
      });
      await stream.writeSSE({ event: "ready", data: "{}" });
      while (!stream.aborted && sessionIsLive(c.get("sessionId") ?? "")) {
        const event = queue.shift();
        if (event) {
          await stream.writeSSE({ event: "change", data: JSON.stringify(event) });
          continue;
        }
        // Wait for the next event, or send a comment every 25 s so proxies keep the stream open.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25_000);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
        if (!queue.length && !stream.aborted) await stream.write(": ping\n\n");
      }
      unsubscribe();
    }),
  );

  if (clientDir && existsSync(clientDir)) {
    app.use("/*", serveStatic({ root: clientDir }));
    app.get("*", serveStatic({ path: join(clientDir, "index.html") }));
  }

  return app;
}
