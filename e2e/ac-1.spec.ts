import { expect, test } from "@playwright/test";
import { uuidv7 } from "../src/shared/uuid.ts";
import { account, signIn } from "./helpers.ts";

test("AC-1: a user signs in with email and password and signs out again", async ({ page }) => {
  const { email, password } = account();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  // At phone width, Sign out sits in the sidebar behind the Pages button (UI-1).
  const pages = page.getByRole("button", { name: "Pages" });
  if (await pages.isVisible()) await pages.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("AC-1: a wrong password shows an error and no workspace", async ({ page }) => {
  const { email } = account();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("definitely-not-the-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("AC-1: a user changes their own password in settings; it needs at least 12 characters", async ({ page }) => {
  const { email, password } = account("e2e-settings-account.json");
  const newPassword = "a-new-password-for-ac-1";
  async function signInWith(pw: string) {
    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(pw);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  async function openSettings() {
    // At phone width, Settings sits in the sidebar behind the Pages button (UI-1).
    const pages = page.getByRole("button", { name: "Pages" });
    if (await pages.isVisible()) await pages.click();
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Change password" })).toBeVisible();
  }
  async function changePassword(current: string, next: string) {
    await page.getByLabel("Current password").fill(current);
    await page.getByLabel("New password").fill(next);
    await page.getByRole("button", { name: "Change password" }).click();
  }

  await signInWith(password);
  await expect(page.getByRole("heading", { name: "Welcome, Settings Tester" })).toBeVisible();
  await openSettings();

  await changePassword(password, "too-short");
  await expect(page.getByRole("alert")).toHaveText("The new password needs at least 12 characters.");
  // The server refuses it too, not only the form.
  const short = await page.request.post("/api/auth/change-password", {
    data: { currentPassword: password, newPassword: "too-short" },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(short.status()).toBe(400);

  await changePassword("not-the-current-password", newPassword);
  await expect(page.getByRole("alert")).toHaveText("The current password is wrong.");

  await changePassword(password, newPassword);
  await expect(page.getByRole("status")).toHaveText("Your password has been changed.");

  // The old password no longer works; the new one does.
  await page.context().clearCookies();
  await signInWith(password);
  await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
  await signInWith(newPassword);
  await expect(page.getByRole("heading", { name: "Welcome, Settings Tester" })).toBeVisible();

  // Put the original password back for the run in the other project.
  await openSettings();
  await changePassword(newPassword, password);
  await expect(page.getByRole("status")).toHaveText("Your password has been changed.");
});

test("AC-1: Settings has a Source link to the repository that opens in a new tab", async ({ page }) => {
  await signIn(page);
  // At phone width, Settings sits in the sidebar behind the Pages button (UI-1).
  const pages = page.getByRole("button", { name: "Pages" });
  if (await pages.isVisible()) await pages.click();
  await page.getByRole("link", { name: "Settings" }).click();
  const source = page.getByRole("link", { name: "Source", exact: true });
  await expect(source).toHaveAttribute("href", "https://github.com/MaRaMinden/mincio");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", /noopener/);
});

test("AC-1: changing the password keeps this browser signed in, also when the page tree reloads at that moment", async ({ page }) => {
  const { email, password } = account("e2e-settings-account.json");
  const other = "another-password-for-ac-1";
  await page.goto("/settings");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Change password" })).toBeVisible();

  // While the server swaps the session, a request that still carries the old one gets a 401.
  let changing = false;
  let refused = () => {};
  await page.route("**/api/pages", (route) => {
    if (!changing) return route.continue();
    return route.fulfill({ status: 401, json: { error: "Not signed in" } }).then(refused);
  });
  await page.route("**/api/auth/change-password", async (route) => {
    changing = true;
    const answered = new Promise<void>((resolve) => (refused = resolve));
    const created = await page.request.post("/api/mutations", {
      data: { type: "page.create", id: uuidv7(), parentId: null, title: "Reload the tree" },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(created.ok()).toBe(true);
    await answered;
    changing = false;
    await route.continue();
  });
  for (const [from, to] of [[password, other], [other, password]]) {
    await page.getByLabel("Current password").fill(from!);
    await page.getByLabel("New password").fill(to!);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("status")).toHaveText("Your password has been changed.");
  }
});
