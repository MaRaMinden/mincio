import { expect, test, type Page } from "@playwright/test";
import { account } from "./helpers.ts";

// These run against the mock OIDC provider that scripts/e2e-server.ts starts in place of Authentik.

async function signInWithAuthentik(page: Page, email: string, name: string, { verified = true } = {}) {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with Authentik" }).click();
  // The mock provider's sign-in page.
  await expect(page).toHaveTitle("Mock Authentik");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email verified").setChecked(verified);
  await page.getByRole("button", { name: "Continue" }).click();
}

async function me(page: Page): Promise<{ id: string; email: string; name: string }> {
  const response = await page.request.get("/api/me");
  expect(response.status()).toBe(200);
  return response.json();
}

test("AC-2: a first sign-in with Authentik creates an account", async ({ page }, info) => {
  // A new email for each run, since both projects share one server.
  const email = `new-${info.project.name}-${Date.now()}@example.org`;
  await signInWithAuthentik(page, email, "New Person");
  await expect(page.getByRole("heading", { name: "Welcome, New Person" })).toBeVisible();
  const first = await me(page);
  expect(first.email).toBe(email);

  // Signing in again reaches the same account, not another new one.
  await page.context().clearCookies();
  await signInWithAuthentik(page, email, "New Person");
  await expect(page.getByRole("heading", { name: "Welcome, New Person" })).toBeVisible();
  expect((await me(page)).id).toBe(first.id);
});

test("AC-2: a sign-in with Authentik for an existing email links to that account", async ({ page }) => {
  const { email, password } = account();
  // The account made with `user add`, reached with its password first.
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  const existing = await me(page);
  await page.context().clearCookies();

  // Authentik gives another name; the existing account keeps its own.
  await signInWithAuthentik(page, email, "Someone Else");
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  expect((await me(page)).id).toBe(existing.id);
});

test("AC-2: a sign-in with Authentik for an existing email that Authentik has not verified does not link", async ({ page }) => {
  // An account no Authentik sign-in has linked yet (the main one is linked by the test above).
  const { email } = account("e2e-coeditor-account.json");
  // Someone who set a teammate's email in Authentik without verifying it.
  await signInWithAuthentik(page, email, "Impostor", { verified: false });
  await expect(page.getByRole("alert")).toContainText("not verified");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(401);
});
