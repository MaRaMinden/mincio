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

/** A database with columns Status, Score and Notes and the given rows (title, score). */
async function seed(page: Page, rows: [string, string | null][] = []) {
  const database = id();
  const [status, score, notes] = [id(), id(), id()];
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Deals ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: status, databaseId: database, name: "Status", propertyType: "select" });
  await mutate(page, { type: "property.create", id: score, databaseId: database, name: "Score", propertyType: "number" });
  await mutate(page, { type: "property.create", id: notes, databaseId: database, name: "Notes", propertyType: "text" });
  for (const [title, value] of rows) {
    const row = id();
    await mutate(page, { type: "row.create", id: row, databaseId: database, title });
    if (value !== null) await mutate(page, { type: "cell.set", rowId: row, propertyId: score, value });
  }
  return database;
}

const headers = (page: Page) => page.getByRole("table", { name: "Rows" }).getByRole("columnheader").filter({ hasNotText: "Add property" });

test("DB-5: \"Move right\" on the second column swaps it with the third, and browser B shows the new order within 1 s", async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b, "e2e-coeditor-account.json");
  const database = await seed(a);
  await a.goto(`/p/${database}`);
  await b.goto(`/p/${database}`);
  await expect(headers(b).filter({ hasText: /\S/ })).toHaveText(["Name", "Status", "Score", "Notes"]);

  await a.getByRole("button", { name: "Status", exact: true }).click();
  await a.getByRole("menuitem", { name: "Move right" }).click();

  await expect(headers(a).filter({ hasText: /\S/ })).toHaveText(["Name", "Score", "Status", "Notes"]);
  await expect(headers(b).filter({ hasText: /\S/ })).toHaveText(["Name", "Score", "Status", "Notes"], { timeout: 1000 });
});

test("DB-5: the first property has no \"Move left\": the title column stays first", async ({ page }) => {
  await signIn(page);
  const database = await seed(page);
  await page.goto(`/p/${database}`);
  await page.getByRole("button", { name: "Status", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Move right" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Move left" })).toHaveCount(0);
});

test("DB-5: choosing Sort, Score, Descending orders the rows with empty values last", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "3"], ["Bo", null], ["Cy", "10"]]);
  await page.goto(`/p/${database}`);
  // DB-7: the names are links.
  const names = {
    toHaveText: (expected: string[]) =>
      expect.poll(() => page.getByRole("table", { name: "Rows" }).getByRole("link").allTextContents()).toEqual(expected),
  };
  await names.toHaveText(["Ann", "Bo", "Cy"]);
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitemradio", { name: "Score" }).click();
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitemradio", { name: "Descending" }).click();
  await names.toHaveText(["Cy", "Ann", "Bo"]);
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitemradio", { name: "Ascending" }).click();
  await names.toHaveText(["Ann", "Cy", "Bo"]);
});

test("DB-5: the Sort button sits left of + Filter", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "3"]]);
  await page.goto(`/p/${database}`);
  const sort = (await page.getByRole("button", { name: /^Sort/ }).boundingBox())!;
  const filter = (await page.getByRole("button", { name: "+ Filter" }).boundingBox())!;
  expect(sort.x + sort.width).toBeLessThanOrEqual(filter.x);
});

test("DB-5: the Sort and + Filter buttons have the same height", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "3"]]);
  await page.goto(`/p/${database}`);
  const sort = (await page.getByRole("button", { name: /^Sort/ }).boundingBox())!;
  const filter = (await page.getByRole("button", { name: "+ Filter" }).boundingBox())!;
  expect(sort.height).toBe(filter.height);
});
