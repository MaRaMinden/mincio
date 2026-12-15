// Prints the SQL that Better Auth needs on top of the existing migrations.
// Use it when adding a Better Auth plugin (for example API keys or OAuth in M1):
//   node scripts/generate-auth-migration.ts > migrations/000N_auth_<what>.sql
// It applies the existing migrations to a temporary database first, so it
// only prints what is missing.
import { getMigrations } from "better-auth/db/migration";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuth } from "../src/server/auth.ts";
import { loadConfig } from "../src/server/config.ts";
import { openDatabase } from "../src/server/db.ts";
import { migrate } from "../src/server/migrate.ts";

const db = openDatabase(mkdtempSync(join(tmpdir(), "suction-gen-")));
migrate(db, join(import.meta.dirname, "..", "migrations"));
// The OIDC plugin adds no tables, so it can stay off here.
const config = loadConfig({});
const auth = createAuth(db, config);
const { compileMigrations } = await getMigrations(auth.options);
process.stdout.write((await compileMigrations()) + "\n");
