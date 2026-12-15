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
export function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "suction-test-"));
  const config = loadConfig({ DATA_DIR: dataDir, PUBLIC_URL: "http://localhost:3000" });
  const db = openDatabase(dataDir);
  migrate(db, join(ROOT, "migrations"));
  const auth = createAuth(db, config);
  const app = createApp(db, auth, config);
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
