import { expect, test } from "@playwright/test";
import { account } from "./helpers.ts";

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
