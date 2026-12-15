import { createHash } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

// Each checkout gets its own port, so e2e runs in parallel worktrees don't collide.
// The port comes from the checkout's path (stable across Playwright's workers);
// the mock OIDC provider uses the next one up. E2E_PORT overrides it.
const port = Number(process.env.E2E_PORT) || 3100 + 2 * (createHash("sha256").update(import.meta.dirname).digest().readUInt16BE(0) % 900);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "retain-on-failure",
    // Locally you can point Playwright at an installed Chrome: PW_CHROME=/usr/bin/google-chrome
    launchOptions: process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "node scripts/e2e-server.ts",
    url: `http://localhost:${port}/health`,
    env: { PORT: String(port) },
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
