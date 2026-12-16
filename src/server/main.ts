import { serve } from "@hono/node-server";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { createCollab } from "./collab.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { scheduleNightly, snapshotBeforeMigrations } from "./backup.ts";
import { assertKnownMigrations, migrate } from "./migrate.ts";

const root = join(import.meta.dirname, "..", "..");
const config = loadConfig();
const db = openDatabase(config.dataDir);

try {
  // DS-2: a database from a newer version stops here, before the snapshot and the migrations.
  assertKnownMigrations(db, join(root, "migrations"), config.allowUnknownMigrations);
  // DS-1: copy the data before any pending migration touches it; if that fails, do not migrate.
  const snapshot = await snapshotBeforeMigrations(db, join(root, "migrations"), config.backupDir);
  if (snapshot) console.log(`Snapshot before migrations: ${snapshot}`);
  const ran = migrate(db, join(root, "migrations"));
  if (ran.length) console.log(`Applied migrations: ${ran.join(", ")}`);
} catch (error) {
  // DS-2: refuse to start when a migration fails.
  console.error((error as Error).message);
  process.exit(1);
}

// DS-1: a backup every night, keeping the newest few.
scheduleNightly(db, config.backupDir, config.backupKeep);

const auth = createAuth(db, config);
// In production the built client is served from dist/client; in development Vite serves it.
const app = createApp(db, auth, config, join(root, "dist", "client"));

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`mincio listening on http://localhost:${info.port}`);
});

// CO-1: page bodies sync over a WebSocket on the same port.
const collab = createCollab(db, auth, config);
server.on("upgrade", collab.upgrade);

// Save page bodies changed in the last 2 s before the process exits (docker stop sends SIGTERM).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void collab.close().finally(() => {
      db.close(); // checkpoints the WAL into mincio.db
      process.exit(0);
    }));
}
