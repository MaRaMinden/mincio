import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
});

const id = () => {
  // A UUIDv7 made in the test: 48 bits of time, then random bits.
  const hex = Date.now().toString(16).padStart(12, "0") + "7" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + "8" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

async function mutate(page: Page, m: Record<string, unknown>) {
  const res = await page.request.post("/api/mutations", { data: m });
  expect(res.ok(), JSON.stringify(m)).toBe(true);
}

/** A database with a text property "Note" and the given rows (title, note). */
async function seed(page: Page, rows: [string, string][]) {
  const database = id();
  const note = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Leads ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: note, databaseId: database, name: "Note", propertyType: "text" });
  for (const [title, value] of rows) {
    const row = id();
    await mutate(page, { type: "row.create", id: row, databaseId: database, title });
    if (value) await mutate(page, { type: "cell.set", rowId: row, propertyId: note, value });
  }
  return database;
}

test("DB-7: a database with 450 rows shows all 450 rows and the line \"450 rows\"", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const database = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Big ${Math.random().toString(36).slice(2, 8)}` });
  const rowIds = Array.from({ length: 450 }, () => id());
  for (let i = 0; i < rowIds.length; i += 25) {
    // Sent in small parallel batches; the rows' order does not matter here.
    await Promise.all(rowIds.slice(i, i + 25).map((row, j) => mutate(page, { type: "row.create", id: row, databaseId: database, title: `Row ${i + j + 1}` })));
  }
  await page.goto(`/p/${database}`);
  await expect(page.getByText("450 rows", { exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: "Rows" }).locator("tbody tr")).toHaveCount(450);
});

test("DB-7: a text cell edited inline saves on Enter and on leaving the cell, and Escape reverts", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "old"], ["Bo", ""]]);
  await page.goto(`/p/${database}`);

  const bo = page.getByRole("textbox", { name: "Note of Bo" });
  await bo.fill("left by blur");
  await page.getByRole("textbox", { name: "Note of Ann" }).click(); // leaving the cell saves
  const ann = page.getByRole("textbox", { name: "Note of Ann" });
  await ann.fill("saved by enter");
  await ann.press("Enter");
  await ann.fill("never saved");
  await ann.press("Escape");
  await expect(ann).toHaveValue("saved by enter");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Note of Bo" })).toHaveValue("left by blur");
  await expect(page.getByRole("textbox", { name: "Note of Ann" })).toHaveValue("saved by enter");
});

test("DB-7: clicking a row's name opens the row page, and the Name cell is a link, not an input", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByRole("textbox", { name: /^Name of / })).toHaveCount(0);
  await table.getByRole("link", { name: "Bo", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]+$/);
  await expect(page.getByLabel("Page title")).toHaveValue("Bo");
});

test("DB-7: the Name link can be reached with Tab and opens the row with Enter", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""]]);
  await page.goto(`/p/${database}`);
  const link = page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Ann", exact: true });
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Page title")).toHaveValue("Ann");
});

test("DB-7: the table has no inline new-row line; \"+ New row\" under the table adds a row at the bottom and opens it", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByRole("textbox", { name: "New row" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "+ New row" })).toHaveCount(2);
  const below = page.getByRole("button", { name: "+ New row" }).last();
  const tableBox = (await table.boundingBox())!;
  const belowBox = (await below.boundingBox())!;
  expect(belowBox.y).toBeGreaterThan(tableBox.y + tableBox.height - 1);
  expect(belowBox.x).toBeLessThan(tableBox.x + 100);

  await below.click();
  await expect(page.getByLabel("Page title")).toBeFocused();
  await page.getByLabel("Page title").fill("Cy");
  await page.getByLabel("Page title").press("Enter");
  await page.goto(`/p/${database}`);
  await expect(table.getByRole("link").filter({ hasText: /^(Ann|Bo|Cy)$/ })).toHaveText(["Ann", "Bo", "Cy"]);
  await expect(page.getByText("3 rows", { exact: true })).toBeVisible();
});

test("DB-7: a row's ··· menu sits left of its Name cell and appears on hover", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  const row = page.getByRole("table", { name: "Rows" }).getByRole("row").filter({ has: page.getByRole("link", { name: "Bo", exact: true }) });
  const menu = row.getByRole("button", { name: "Actions for Bo" });
  await expect(menu).toHaveCSS("opacity", "0");
  const nameBefore = (await row.getByRole("link", { name: "Bo", exact: true }).boundingBox())!;
  await row.hover();
  await expect(menu).toHaveCSS("opacity", "1");
  const menuBox = (await menu.boundingBox())!;
  const nameAfter = (await row.getByRole("link", { name: "Bo", exact: true }).boundingBox())!;
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(nameAfter.x);
  expect(nameAfter.x).toBe(nameBefore.x); // hovering does not shift the Name column
});

test("DB-7: Delete in a row's menu removes it from the table and lists it in the trash", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("button", { name: "Actions for Bo" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Bo", exact: true })).toHaveCount(0);
  await expect(page.getByText("1 row", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Trash" }).click();
  await expect(page.getByText("Bo", { exact: true })).toBeVisible();
});

test("DB-7: a row page has no ··· menu of its own", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Bo", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Bo");
  await expect(page.getByRole("button", { name: /^Page actions/ })).toHaveCount(0);
});
