import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { createAuth } from "../src/server/auth.ts";
import { loadConfig } from "../src/server/config.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";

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
