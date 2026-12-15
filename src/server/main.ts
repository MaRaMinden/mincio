import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { createCollab } from "./collab.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { migrate } from "./migrate.ts";

const root = join(import.meta.dirname, "..", "..");
const config = loadConfig();
const db = openDatabase(config.dataDir);

try {
  const ran = migrate(db, join(root, "migrations"));
  if (ran.length) console.log(`Applied migrations: ${ran.join(", ")}`);
} catch (error) {
  // DS-2: refuse to start when a migration fails.
  console.error((error as Error).message);
  process.exit(1);
}

const auth = createAuth(db, config);
const app = createApp(db, auth, config);

// In production the built client is served from dist/client; in development Vite serves it.
const clientDir = join(root, "dist", "client");
if (existsSync(clientDir)) {
  app.use("/*", serveStatic({ root: clientDir }));
  app.get("*", serveStatic({ path: join(clientDir, "index.html") }));
}

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`suction listening on http://localhost:${info.port}`);
});

// CO-1: page bodies sync over a WebSocket on the same port.
const collab = createCollab(db, auth, config);
server.on("upgrade", collab.upgrade);

// Save page bodies changed in the last 2 s before the process exits (docker stop sends SIGTERM).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void collab.close().finally(() => process.exit(0)));
}
