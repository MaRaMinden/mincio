import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { IMAGE_LIMIT_MESSAGE, imageType, MAX_IMAGE_BYTES } from "../shared/files.ts";
import { Mutation } from "../shared/pages.ts";
import type { Auth } from "./auth.ts";
import type { Config } from "./config.ts";
import type { DB } from "./db.ts";
import { readFile, storeFile } from "./files.ts";
import { createEvents, type ChangeEvent } from "./events.ts";
import { createMcpEndpoint } from "./mcp.ts";
import { applyMutation, listTrash, listTree, MutationError } from "./pages.ts";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type User = { id: string; email: string; name: string };

type Env = {
  Variables: {
    user: User;
  };
};

/** Routes that answer without a session. Every other /api route needs one (AC-3). */
export const PUBLIC_API_ROUTES = ["/api/auth/*", "/api/config"];

const SECURITY_HEADERS = {
  // SEC-2: no inline scripts; styles may be inline because the editor and the design use style attributes.
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

export function createApp(db: DB, auth: Auth, config: Config) {
  const app = new Hono<Env>();
  const events = createEvents();
  const mcp = createMcpEndpoint();

  /** AC-3: the one place credentials are checked, for /api and /mcp. AI-2 adds API keys and OAuth tokens here. */
  async function authenticate(headers: Headers): Promise<User | null> {
    const session = await auth.api.getSession({ headers });
    return session && { id: session.user.id, email: session.user.email, name: session.user.name };
  }

  app.use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  // Sign-in, sign-out and OIDC callbacks are handled by Better Auth.
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  // Tells the sign-in page whether to show the Authentik button.
  app.get("/api/config", (c) => c.json({ oidc: config.oidc !== null }));

  // AC-3: everything else under /api needs a valid session.
  app.use("/api/*", async (c, next) => {
    const user = await authenticate(c.req.raw.headers);
    if (!user) return c.json({ error: "Not signed in" }, 401);
    c.set("user", user);
    await next();
  });

  // AI-1: MCP over Streamable HTTP, read-only tools (AI-3).
  app.all("/mcp", async (c) => {
    if (!(await authenticate(c.req.raw.headers))) return c.json({ error: "Not signed in" }, 401);
    return mcp.fetch(c.req.raw);
  });

  app.get("/api/me", (c) => c.json(c.get("user")));

  // PG-1: the page tree for the sidebar.
  app.get("/api/pages", (c) => c.json({ pages: listTree(db) }));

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
    if (!(await authenticate(c.req.raw.headers))) return c.json({ error: "Not signed in" }, 401);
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
      if (applyMutation(db, parsed.data, c.get("user").id)) events.emit({ type: "tree" });
    } catch (error) {
      if (error instanceof MutationError) return c.json({ error: error.message }, error.status);
      throw error;
    }
    return c.json({ ok: true });
  });

  // Change events: one stream per open browser; each event names what to reload.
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
      while (!stream.aborted) {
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

  return app;
}
