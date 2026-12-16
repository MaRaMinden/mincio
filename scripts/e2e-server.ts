// Starts a throwaway mincio instance for the Playwright tests: a fresh data
// folder, three test accounts, the built client (run `npm run build` first), and a
// mock OIDC provider (scripts/oidc-mock.ts) so "Sign in with Authentik" works.
// Their credentials go to test-results/e2e-account.json, e2e-settings-account.json and e2e-coeditor-account.json.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mincio-e2e-"));
process.env.PORT ??= "3100";
process.env.PUBLIC_URL ??= `http://localhost:${process.env.PORT}`;

// AC-2: a mock OIDC provider on the next port stands in for Authentik.
const { startOidcMock, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } = await import("./oidc-mock.ts");
process.env.OIDC_ISSUER = await startOidcMock(Number(process.env.PORT) + 1);
process.env.OIDC_CLIENT_ID = MOCK_CLIENT_ID;
process.env.OIDC_CLIENT_SECRET = MOCK_CLIENT_SECRET;

const { loadConfig } = await import("../src/server/config.ts");
const { openDatabase } = await import("../src/server/db.ts");
const { migrate } = await import("../src/server/migrate.ts");
const { createAuth } = await import("../src/server/auth.ts");
const { addUser } = await import("../src/server/users.ts");

const config = loadConfig();
const db = openDatabase(config.dataDir);
migrate(db, join(root, "migrations"));
const auth = createAuth(db, config);
const email = "e2e@example.org";
const password = await addUser(auth, email, "E2E Tester");
// A second account for the password-change test (AC-1), so the main one keeps its password.
const settingsEmail = "settings@example.org";
const settingsPassword = await addUser(auth, settingsEmail, "Settings Tester");
// A third account for co-editing (CO-1), so each browser's cursor shows a different name.
const coeditorEmail = "coeditor@example.org";
const coeditorPassword = await addUser(auth, coeditorEmail, "Cursor Tester");
// A fourth account for AI sign-in (AI-2): keys and app authorizations belong to one user.
const aiEmail = "ai@example.org";
const aiPassword = await addUser(auth, aiEmail, "AI Tester");
// A fifth account for AI writes (AI-6), so its keys and apps never show up in AI-2's lists.
const aiWriteEmail = "ai-write@example.org";
const aiWritePassword = await addUser(auth, aiWriteEmail, "AI Write Tester");
db.close();

mkdirSync(join(root, "test-results"), { recursive: true });
writeFileSync(join(root, "test-results", "e2e-account.json"), JSON.stringify({ email, password }));
writeFileSync(
  join(root, "test-results", "e2e-settings-account.json"),
  JSON.stringify({ email: settingsEmail, password: settingsPassword }),
);
writeFileSync(
  join(root, "test-results", "e2e-coeditor-account.json"),
  JSON.stringify({ email: coeditorEmail, password: coeditorPassword }),
);
writeFileSync(join(root, "test-results", "e2e-ai-account.json"), JSON.stringify({ email: aiEmail, password: aiPassword }));
writeFileSync(join(root, "test-results", "e2e-ai-write-account.json"), JSON.stringify({ email: aiWriteEmail, password: aiWritePassword }));

await import("../src/server/main.ts");
