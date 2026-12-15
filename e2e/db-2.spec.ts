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

/** A database with a select property "Status" and the given rows (name, status). */
async function seed(page: Page, rows: [string, string][]) {
  const database = id();
  const status = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Leads ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: status, databaseId: database, name: "Status", propertyType: "select" });
  for (const [title, value] of rows) {
    const row = id();
    await mutate(page, { type: "row.create", id: row, databaseId: database, title });
    await mutate(page, { type: "cell.set", rowId: row, propertyId: status, value });
  }
  return database;
}

test("DB-2: renaming option \"Lead\" to \"Prospect\" changes every cell that showed \"Lead\"", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "Lead"], ["Bo", "Lead"], ["Cy", "Customer"]]);
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByText("Lead", { exact: true })).toHaveCount(2);

  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit options" }).click();
  const dialog = page.getByRole("dialog", { name: "Options of Status" });
  const option = dialog.getByLabel("Option Lead", { exact: true });
  await option.fill("Prospect");
  await option.press("Enter");
  await dialog.getByRole("button", { name: "Close" }).click();

  await expect(table.getByText("Prospect", { exact: true })).toHaveCount(2);
  await expect(table.getByText("Lead", { exact: true })).toHaveCount(0);
  await expect(table.getByText("Customer", { exact: true })).toHaveCount(1);
});

test("DB-2: deleting an option says how many rows use it and empties those cells", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "Lead"], ["Bo", "Lead"], ["Cy", "Customer"]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit options" }).click();
  const dialog = page.getByRole("dialog", { name: "Options of Status" });
  const message = new Promise<string>((resolve) =>
    page.once("dialog", (d) => {
      resolve(d.message());
      void d.accept();
    }),
  );
  await dialog.getByRole("button", { name: "Delete option Lead" }).click();
  expect(await message).toContain("2 rows");
  await dialog.getByRole("button", { name: "Close" }).click();
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByText("Lead", { exact: true })).toHaveCount(0);
  await expect(table.getByText("Customer", { exact: true })).toHaveCount(1);
});

test("DB-2: add a number property, a non-number is rejected in the cell and a number is saved; deleting the property asks first", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "Lead"]]);
  await page.goto(`/p/${database}`);

  await page.getByRole("button", { name: "+ Add property" }).click();
  const add = page.getByRole("dialog", { name: "Add property" });
  await add.getByLabel("Property name").fill("Score");
  await add.getByLabel("Type").selectOption("Number");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Score", exact: true })).toBeVisible();

  const cell = page.getByLabel("Score of Ann");
  await cell.fill("abc");
  await cell.press("Enter");
  await expect(cell).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Enter a number")).toBeVisible();
  await cell.fill("-3.5");
  await cell.press("Enter");
  await page.reload();
  await expect(page.getByLabel("Score of Ann")).toHaveValue("-3.5");

  // A property name is unique ignoring case.
  await page.getByRole("button", { name: "+ Add property" }).click();
  await page.getByLabel("Property name").fill("status");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Add property" }).getByRole("alert")).toContainText("already");
  await page.getByRole("button", { name: "Cancel" }).click();

  // Deleting asks first; dismissing keeps the column, accepting removes it.
  await page.getByRole("button", { name: "Score", exact: true }).click();
  page.once("dialog", (d) => void d.dismiss());
  await page.getByRole("menuitem", { name: "Delete property" }).click();
  await expect(page.getByRole("button", { name: "Score", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Score", exact: true }).click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("menuitem", { name: "Delete property" }).click();
  await expect(page.getByRole("button", { name: "Score", exact: true })).toHaveCount(0);
});

test("DB-2: the row page shows the properties and edits them", async ({ page }) => {
  await signIn(page);
  const database = await seed(page, [["Ann", "Lead"]]);
  await page.goto(`/p/${database}`);
  await page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Ann" }).click();
  const properties = page.getByRole("region", { name: "Properties" });
  await expect(properties.getByLabel("Status of Ann")).toHaveValue("Lead");
  await properties.getByLabel("Status of Ann").fill("Customer");
  await properties.getByLabel("Status of Ann").press("Enter");
  await page.reload();
  await expect(page.getByRole("region", { name: "Properties" }).getByLabel("Status of Ann")).toHaveValue("Customer");
});
