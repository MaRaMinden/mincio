import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A test account that scripts/e2e-server.ts creates (the main one by default). */
export function account(file = "e2e-account.json"): { email: string; password: string } {
  return JSON.parse(readFileSync(join(import.meta.dirname, "..", "test-results", file), "utf8"));
}

export async function signIn(page: Page) {
  const { email, password } = account();
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Welcome, E2E Tester" }).waitFor();
}
