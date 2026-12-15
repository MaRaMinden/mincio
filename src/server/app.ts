import { Hono } from "hono";
import type { Auth } from "./auth.ts";
import type { Config } from "./config.ts";

type Env = {
  Variables: {
    user: { id: string; email: string; name: string };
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

export function createApp(auth: Auth, config: Config) {
  const app = new Hono<Env>();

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
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "Not signed in" }, 401);
    c.set("user", { id: session.user.id, email: session.user.email, name: session.user.name });
    await next();
  });

  app.get("/api/me", (c) => c.json(c.get("user")));

  return app;
}
