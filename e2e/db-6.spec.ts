import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
});

const id = () => {
  const hex = Date.now().toString(16).padStart(12, "0") + "7" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + "8" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

async function mutate(page: Page, m: Record<string, unknown>) {
  const res = await page.request.post("/api/mutations", { data: m });
  expect(res.ok(), JSON.stringify(m)).toBe(true);
}

/** A database with Status (select) and Score (number); rows are [title, status, score]. */
async function seed(page: Page) {
  const database = id();
  const [status, score] = [id(), id()];
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Deals ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: status, databaseId: database, name: "Status", propertyType: "select" });
  await mutate(page, { type: "property.create", id: score, databaseId: database, name: "Score", propertyType: "number" });
  for (const [title, s, n] of [["Ann", "Lead", "3"], ["Bo", "Customer", "7"], ["Cy", "Lead", "10"], ["Dee", "Lead", "5"], ["Eli", "Contacted", "1"]]) {
    const row = id();
    await mutate(page, { type: "row.create", id: row, databaseId: database, title: title! });
    await mutate(page, { type: "cell.set", rowId: row, propertyId: status, value: s! });
    await mutate(page, { type: "cell.set", rowId: row, propertyId: score, value: n! });
  }
  return database;
}

/** The row titles in order. DB-7 made the titles inputs. */
const names = (page: Page) => ({
  toHaveText: (expected: string[]) =>
    expect.poll(() => page.getByRole("table", { name: "Rows" }).getByRole("textbox", { name: /^Name of / }).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(expected),
  toHaveCount: (n: number) => expect.poll(() => page.getByRole("table", { name: "Rows" }).getByRole("textbox", { name: /^Name of / }).count()).toBe(n),
});

async function filterLead(page: Page) {
  await page.getByRole("button", { name: "+ Filter" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  const editor = page.getByRole("dialog", { name: "Filter Status" });
  await editor.getByLabel("Operator").selectOption("is any of");
  await editor.getByLabel("Lead", { exact: true }).check();
  await expect(page.getByRole("button", { name: "Status is any of: Lead", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
}

async function sortScoreDescending(page: Page) {
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitemradio", { name: "Score" }).click();
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitemradio", { name: "Descending" }).click();
}

test("DB-6: opening a copied table URL in a new browser session shows the same rows in the same order", async ({ browser, page }) => {
  await signIn(page);
  const database = await seed(page);
  await page.goto(`/p/${database}`);
  await filterLead(page);
  await sortScoreDescending(page);
  await names(page).toHaveText(["Cy", "Dee", "Ann"]);
  const url = page.url();
  expect(url).toContain("filters=");
  expect(url).toContain("sort=");

  const other = await (await browser.newContext()).newPage();
  await signIn(other, "e2e-coeditor-account.json");
  await other.goto(url);
  await names(other).toHaveText(["Cy", "Dee", "Ann"]);
  await expect(other.getByRole("button", { name: "Status is any of: Lead", exact: true })).toBeVisible();
});

test("DB-6: \"Save view\" adds a tab; changing a filter while it is open changes only the URL until \"Update\" is clicked", async ({ browser, page }) => {
  await signIn(page);
  const database = await seed(page);
  const other = await (await browser.newContext()).newPage();
  await signIn(other, "e2e-coeditor-account.json");
  await page.goto(`/p/${database}`);
  await other.goto(`/p/${database}`);
  const tabs = (p: Page) => p.getByRole("tablist", { name: "Views" });
  await expect(tabs(page).getByRole("tab", { name: "All rows" })).toHaveAttribute("aria-selected", "true");

  await filterLead(page);
  await page.getByRole("button", { name: "+ Save view" }).click();
  await page.getByRole("textbox", { name: "View name" }).fill("Open leads");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tabs(page).getByRole("tab", { name: "Open leads" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\?view=/);
  // Browser B gets the tab within a second.
  await expect(tabs(other).getByRole("tab", { name: "Open leads" })).toBeVisible({ timeout: 1000 });

  // A duplicate name (ignoring case) is refused with a message.
  await page.getByRole("tab", { name: "All rows" }).click();
  await names(page).toHaveCount(5);
  await page.getByRole("button", { name: "+ Save view" }).click();
  await page.getByRole("textbox", { name: "View name" }).fill("open LEADS");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("already exists");
  await page.keyboard.press("Escape");

  // Open the view, add a sort: only the URL changes.
  await page.getByRole("tab", { name: "Open leads" }).click();
  await names(page).toHaveText(["Ann", "Cy", "Dee"]);
  await sortScoreDescending(page);
  await names(page).toHaveText(["Cy", "Dee", "Ann"]);
  const changed = page.url();
  await page.reload();
  await names(page).toHaveText(["Cy", "Dee", "Ann"]);
  await page.goto(`/p/${database}?view=${new URL(changed).searchParams.get("view")}`);
  await names(page).toHaveText(["Ann", "Cy", "Dee"]); // the saved view is unchanged

  // "Update" stores the change.
  await page.goto(changed);
  await page.getByRole("button", { name: "Save view" }).click();
  await page.getByRole("menuitem", { name: "Update “Open leads”" }).click();
  await page.goto(`/p/${database}?view=${new URL(changed).searchParams.get("view")}`);
  await names(page).toHaveText(["Cy", "Dee", "Ann"]);
});
