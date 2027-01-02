import { serve } from "@hono/node-server";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { catchUpLinks, createCollab } from "./collab.ts";
import { loadConfig } from "./config.ts";
import { createEvents } from "./events.ts";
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

// PG-7: bodies saved by a version without backlinks.
catchUpLinks(db, config.publicUrl);

// DS-1: a backup every night, keeping the newest few.
scheduleNightly(db, config.backupDir, config.backupKeep);

const auth = createAuth(db, config);
// CO-1: page bodies sync over a WebSocket on the same port. The app shares its Hocuspocus and change
// events, so AI writes (AI-6) reach open editors and a person's edit ends the AI marker everywhere.
const events = createEvents();
const collab = createCollab(db, auth, config, events);
// In production the built client is served from dist/client; in development Vite serves it.
const app = createApp(db, auth, config, join(root, "dist", "client"), { events, collab });

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`mincio listening on http://localhost:${info.port}`);
});

server.on("upgrade", collab.upgrade);
// AC-1: an open page does not outlive its session by more than 10 s.
setInterval(collab.closeEndedSessions, 10_000).unref();

// Save page bodies changed in the last 2 s before the process exits (docker stop sends SIGTERM).
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void collab.close().finally(() => {
      db.close(); // checkpoints the WAL into mincio.db
      process.exit(0);
    }));
}
