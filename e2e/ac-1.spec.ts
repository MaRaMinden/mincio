import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const account = () =>
  JSON.parse(readFileSync(join(import.meta.dirname, "..", "test-results", "e2e-account.json"), "utf8")) as {
    email: string;
    password: string;
  };

test("AC-1: a user signs in with email and password and signs out again", async ({ page }) => {
  const { email, password } = account();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome, E2E Tester" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("AC-1: a wrong password shows an error and no workspace", async ({ page }) => {
  const { email } = account();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("definitely-not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email or password is wrong.");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
