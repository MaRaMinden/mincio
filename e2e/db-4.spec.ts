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

test("DB-4: a filter chip shows only the matching rows and × removes it", async ({ page }) => {
  await signIn(page);
  const database = id();
  const status = id();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: `Leads ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(page, { type: "property.create", id: status, databaseId: database, name: "Status", propertyType: "select" });
  for (const [title, value] of [["Ann", "Lead"], ["Bo", "Customer"], ["Cy", "Lead"], ["Dee", "Contacted"]]) {
    const row = id();
    await mutate(page, { type: "row.create", id: row, databaseId: database, title });
    await mutate(page, { type: "cell.set", rowId: row, propertyId: status, value });
  }
  await page.goto(`/p/${database}`);
  const table = page.getByRole("table", { name: "Rows" });
  // The header row, four rows and the "New row…" line (DB-7).
  await expect(table.getByRole("row")).toHaveCount(6);

  await page.getByRole("button", { name: "+ Filter" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  const editor = page.getByRole("dialog", { name: "Filter Status" });
  await editor.getByLabel("Operator").selectOption("is any of");
  await editor.getByLabel("Lead", { exact: true }).check();
  await expect(page.getByRole("button", { name: "Status is any of: Lead", exact: true })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("link", { name: "Bo" })).toHaveCount(0);

  await page.getByRole("button", { name: "Remove filter Status is any of: Lead" }).click();
  await expect(table.getByRole("row")).toHaveCount(6);
});

test("DB-4: a relation filter picks a row of the linked database and shows only the rows linked to it", async ({ page }) => {
  await signIn(page);
  const tag = Math.random().toString(36).slice(2, 8);
  const contacts = { id: id(), rows: { Ann: id(), Bo: id(), Cy: id() } };
  const companies = { id: id(), title: `Companies ${tag}`, rows: { Acme: id(), Zeta: id() } };
  await mutate(page, { type: "database.create", id: contacts.id, parentId: null, title: `Contacts ${tag}` });
  await mutate(page, { type: "database.create", id: companies.id, parentId: null, title: companies.title });
  for (const [title, rowId] of Object.entries(contacts.rows)) await mutate(page, { type: "row.create", id: rowId, databaseId: contacts.id, title });
  for (const [title, rowId] of Object.entries(companies.rows)) await mutate(page, { type: "row.create", id: rowId, databaseId: companies.id, title });
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  await mutate(page, { type: "relation.link", propertyId: company, rowId: contacts.rows.Ann, targetRowId: companies.rows.Acme });
  await mutate(page, { type: "relation.link", propertyId: company, rowId: contacts.rows.Bo, targetRowId: companies.rows.Zeta });
  await page.goto(`/p/${contacts.id}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByRole("row")).toHaveCount(5); // header, three rows and the "New row…" line (DB-7)

  await page.getByRole("button", { name: "+ Filter" }).click();
  await page.getByRole("menuitem", { name: "Company" }).click();
  const editor = page.getByRole("dialog", { name: "Filter Company" });
  await editor.getByLabel("Operator").selectOption("contains row");
  await expect(editor.getByRole("combobox", { name: "Row", exact: true }).getByRole("option")).toHaveCount(3); // "Choose a row", Acme, Zeta
  await editor.getByRole("combobox", { name: "Row", exact: true }).selectOption({ label: "Acme" });
  await expect(page.getByRole("button", { name: "Company contains Acme", exact: true })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table.getByRole("textbox", { name: "Name of Ann" })).toBeVisible();

  await page.getByRole("button", { name: "Remove filter Company contains Acme" }).click();
  await expect(table.getByRole("row")).toHaveCount(5); // header, three rows and the "New row…" line (DB-7)
});
