// Account, backup and export commands (AC-1, DS-1, DS-3). Run on the server:
//   node src/server/cli.ts user add <email> [name]
//   node src/server/cli.ts user reset-password <email>
//   node src/server/cli.ts user remove <email>
//   node src/server/cli.ts backup <file>      (DS-1: consistent copy of the database, safe while the app runs)
//   node src/server/cli.ts export <dir>       (DS-3: the workspace as Markdown files, safe while the app runs)
// In Docker: docker compose exec app-staging node src/server/cli.ts user add <email>
import { existsSync } from "node:fs";
import { join } from "node:path";
import { backupTo, snapshotBeforeMigrations } from "./backup.ts";
import { createAuth } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { exportWorkspace } from "./export.ts";
import { assertKnownMigrations, migrate, pendingMigrations } from "./migrate.ts";
import { addUser, removeUser, resetPassword } from "./users.ts";

const [group, command, email, name] = process.argv.slice(2);
const migrations = join(import.meta.dirname, "..", "..", "migrations");
const usage = "Usage: user add <email> [name] | user reset-password <email> | user remove <email> | backup <file> | export <dir>";

if (group === "backup" && command) {
  const config = loadConfig();
  const db = openDatabase(config.dataDir);
  try {
    await backupTo(db, command);
    console.log(`Backup written to ${command}`);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  process.exit(0);
}

if (group === "export" && command) {
  try {
    const config = loadConfig();
    if (!existsSync(join(config.dataDir, "mincio.db"))) throw new Error(`There is no database in ${config.dataDir}.`);
    const db = openDatabase(config.dataDir, { readonly: true });
    assertKnownMigrations(db, migrations, config.allowUnknownMigrations);
    const { pending } = pendingMigrations(db, migrations);
    if (pending.length) throw new Error(`The database lacks migrations of this version: ${pending.join(", ")}. Start the app once to apply them, then export again.`);
    const { pages, images } = exportWorkspace(db, command, config.publicUrl);
    db.close();
    console.log(`Exported ${pages} ${pages === 1 ? "page" : "pages"} and ${images} ${images === 1 ? "image" : "images"} to ${command}`);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  process.exit(0);
}

if (group !== "user" || !command || !email) {
  console.error(usage);
  process.exit(2);
}

const config = loadConfig();
const db = openDatabase(config.dataDir);
assertKnownMigrations(db, migrations, config.allowUnknownMigrations); // DS-2
await snapshotBeforeMigrations(db, migrations, config.backupDir); // DS-1
migrate(db, migrations);
const auth = createAuth(db, config);

try {
  if (command === "add") {
    const password = await addUser(auth, email, name);
    console.log(`Created ${email}. Password: ${password}`);
  } else if (command === "reset-password") {
    const password = await resetPassword(auth, email);
    console.log(`New password for ${email}: ${password} (all sessions ended)`);
  } else if (command === "remove") {
    await removeUser(auth, email);
    console.log(`Removed ${email}`);
  } else {
    console.error(usage);
    process.exit(2);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
