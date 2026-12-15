import { expect, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A test account that scripts/e2e-server.ts creates (the main one by default). */
export function account(file = "e2e-account.json"): { email: string; password: string } {
  return JSON.parse(readFileSync(join(import.meta.dirname, "..", "test-results", file), "utf8"));
}

export async function signIn(page: Page, file = "e2e-account.json") {
  const { email, password } = account(file);
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: /^Welcome, / }).waitFor();
}

/** PG-1: creates a page with "+ New page" (or "New sub-page" on the open page) and gives it a title. */
export async function createPage(page: Page, title: string, { sub = false } = {}) {
  // Wait for the new page before typing, or a slow browser types into the previous page's title.
  const before = page.url();
  if (sub) {
    await page.getByRole("button", { name: "Page actions" }).click();
    await page.getByRole("menuitem", { name: "New sub-page" }).click();
  } else {
    await page.getByRole("button", { name: "+ New page" }).click();
  }
  await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/p/"));
  const input = page.getByLabel("Page title");
  await expect(input).toHaveValue("");
  await input.fill(title);
  await input.press("Enter");
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true }).waitFor();
}

/** The titles of the top-level pages in the sidebar, in order. */
export function topLevelTitles(page: Page) {
  return page.locator('ul[aria-label="Page tree"] > li > .tree-row a').allTextContents();
}

/** Browser A (E2E Tester) creates a page; browser B (Cursor Tester) opens it from the sidebar. */
export async function twoBrowsersOnOnePage(browser: Browser, title: string) {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b, "e2e-coeditor-account.json");
  await createPage(a, title);
  await b.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true }).click();
  await expect(b.getByLabel("Page title")).toHaveValue(title);
  return { a, b };
}
