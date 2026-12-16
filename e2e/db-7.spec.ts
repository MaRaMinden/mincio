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
  await expect(page.getByRole("table", { name: "Rows" }).locator("tbody tr")).toHaveCount(451); // 450 rows and the "New row" line
});

test("DB-7: a title and a text cell edited inline save on Enter and on leaving the cell, and Escape reverts", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "old"], ["Bo", ""]]);
  await page.goto(`/p/${database}`);

  const title = page.getByRole("textbox", { name: "Name of Ann" });
  await title.fill("Anna");
  await title.press("Enter");
  const note = page.getByRole("textbox", { name: "Note of Bo" });
  await note.fill("left by blur");
  await page.getByRole("textbox", { name: "Note of Anna" }).click(); // leaving the cell saves
  const escaped = page.getByRole("textbox", { name: "Note of Anna" });
  await escaped.fill("never saved");
  await escaped.press("Escape");
  await expect(escaped).toHaveValue("old");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Name of Anna" })).toHaveValue("Anna");
  await expect(page.getByRole("textbox", { name: "Note of Bo" })).toHaveValue("left by blur");
  await expect(page.getByRole("textbox", { name: "Note of Anna" })).toHaveValue("old");
  // The title still opens the row page.
  await page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Anna", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Anna");
});

test("DB-7: typing in \"New row…\" adds the row at the bottom of the table", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  const newRow = page.getByRole("textbox", { name: "New row" });

  await newRow.fill("Cy");
  await newRow.press("Enter");
  await expect(table.getByRole("textbox", { name: "Name of Cy" })).toBeVisible();
  await expect(newRow).toHaveValue("");
  await newRow.fill("Di");
  await page.getByRole("textbox", { name: "Name of Ann" }).click(); // leaving the field adds the row
  await expect(table.getByRole("textbox", { name: "Name of Di" })).toBeVisible();
  await newRow.focus();
  await newRow.blur(); // an empty entry adds nothing
  await expect(page.getByText("4 rows", { exact: true })).toBeVisible();

  await page.reload();
  await expect(table.getByRole("textbox", { name: "Name of Di" })).toBeVisible();
  const titles = await table.locator("tbody tr input[aria-label^='Name of ']").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(titles).toEqual(["Ann", "Bo", "Cy", "Di"]);
});

test("DB-7: Delete in a row's menu removes it from the table and lists it in the trash", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("button", { name: "Actions for Bo" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("textbox", { name: "Name of Bo" })).toHaveCount(0);
  await expect(page.getByText("1 row", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Trash" }).click();
  await expect(page.getByText("Bo", { exact: true })).toBeVisible();
});

test("DB-7: a row page has Delete in its menu, which sends the row to the trash and returns to the database", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", ""], ["Bo", ""]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Bo", exact: true }).click();
  await page.getByRole("button", { name: "Page actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${database}$`));
  await expect(page.getByRole("textbox", { name: "Name of Bo" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Name of Ann" })).toBeVisible();
});
