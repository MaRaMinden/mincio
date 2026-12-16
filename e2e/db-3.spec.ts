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

/** Contacts (rows A, B) and Companies (rows X, Y), with unique database names. */
async function seed(page: Page) {
  const tag = Math.random().toString(36).slice(2, 8);
  const contacts = { id: id(), title: `Contacts ${tag}`, rows: { A: id(), B: id() } };
  const companies = { id: id(), title: `Companies ${tag}`, rows: { X: id(), Y: id() } };
  await mutate(page, { type: "database.create", id: contacts.id, parentId: null, title: contacts.title });
  await mutate(page, { type: "database.create", id: companies.id, parentId: null, title: companies.title });
  for (const [title, rowId] of Object.entries(contacts.rows)) await mutate(page, { type: "row.create", id: rowId, databaseId: contacts.id, title });
  for (const [title, rowId] of Object.entries(companies.rows)) await mutate(page, { type: "row.create", id: rowId, databaseId: companies.id, title });
  return { contacts, companies };
}

/** Adds a relation property to the open database through "+ Add property". */
async function addRelation(page: Page, name: string, target: string) {
  await page.getByRole("button", { name: "+ Add property" }).click();
  const dialog = page.getByRole("dialog", { name: "Add property" });
  await dialog.getByLabel("Property name").fill(name);
  await dialog.getByLabel("Type").selectOption("Relation");
  await dialog.getByLabel("Linked database").selectOption({ label: target });
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
}

/** Ticks or unticks a row in the "Edit links" dialog of a cell. */
async function toggleLink(page: Page, cell: string, row: string) {
  await page.getByRole("group", { name: cell }).getByRole("button", { name: "Edit links" }).click();
  const dialog = page.getByRole("dialog", { name: cell });
  await dialog.getByRole("checkbox", { name: row, exact: true }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
}

test("DB-3: linking contact A to company X on A's row shows A in X's Contacts cell; removing it on X's row empties A's Company cell", async ({ page }) => {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  await page.goto(`/p/${contacts.id}`);
  await addRelation(page, "Company", companies.title);

  // Only the rows of the linked database can be picked.
  await page.goto(`/p/${contacts.rows.A}`);
  const properties = page.getByRole("region", { name: "Properties" });
  await properties.getByRole("group", { name: "Company of A" }).getByRole("button", { name: "Edit links" }).click();
  const picker = page.getByRole("dialog", { name: "Company of A" });
  await expect(picker.getByRole("checkbox")).toHaveCount(2);
  await expect(picker.getByRole("checkbox", { name: "X", exact: true })).toBeVisible();
  await expect(picker.getByRole("checkbox", { name: "B", exact: true })).toHaveCount(0);
  await picker.getByRole("checkbox", { name: "X", exact: true }).click();
  await picker.getByRole("button", { name: "Close" }).click();
  await expect(properties.getByRole("group", { name: "Company of A" }).getByRole("link", { name: "X" })).toBeVisible();

  // The counterpart column named after Contacts shows A on X's row.
  await page.goto(`/p/${companies.id}`);
  const table = page.getByRole("table", { name: "Rows" });
  await expect(page.getByRole("button", { name: contacts.title, exact: true })).toBeVisible();
  await expect(table.getByRole("group", { name: `${contacts.title} of X` }).getByRole("link", { name: "A" })).toBeVisible();

  // Removing the link on X's row empties A's Company cell.
  await toggleLink(page, `${contacts.title} of X`, "A");
  await expect(table.getByRole("group", { name: `${contacts.title} of X` }).getByRole("link")).toHaveCount(0);
  await page.goto(`/p/${contacts.id}`);
  await expect(page.getByRole("table", { name: "Rows" }).getByRole("group", { name: "Company of A" }).getByRole("link")).toHaveCount(0);
});

test("DB-3: trashing X empties A's Company cell; restoring X brings the link back", async ({ page }) => {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  await mutate(page, { type: "relation.link", propertyId: company, rowId: contacts.rows.A, targetRowId: companies.rows.X });
  await page.goto(`/p/${contacts.id}`);
  const cell = page.getByRole("table", { name: "Rows" }).getByRole("group", { name: "Company of A" });
  await expect(cell.getByRole("link", { name: "X" })).toBeVisible();

  await mutate(page, { type: "page.delete", id: companies.rows.X });
  await page.reload();
  await expect(page.getByRole("table", { name: "Rows" }).getByRole("group", { name: "Company of A" })).toBeVisible();
  await expect(cell.getByRole("link")).toHaveCount(0);

  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Trash" }).click();
  await page.getByRole("button", { name: "Restore X" }).click();
  await page.goto(`/p/${contacts.id}`);
  await expect(page.getByRole("table", { name: "Rows" }).getByRole("group", { name: "Company of A" }).getByRole("link", { name: "X" })).toBeVisible();
});

test("DB-3: deleting a relation column asks first and removes both columns", async ({ page }) => {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  await page.goto(`/p/${companies.id}`);
  const counterpart = page.getByRole("button", { name: contacts.title, exact: true });
  await counterpart.click();
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Company");
    void d.dismiss();
  });
  await page.getByRole("menuitem", { name: "Delete property" }).click();
  await expect(counterpart).toBeVisible();
  await counterpart.click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("menuitem", { name: "Delete property" }).click();
  await expect(counterpart).toHaveCount(0);
  await page.goto(`/p/${contacts.id}`);
  await expect(page.getByRole("button", { name: "Company", exact: true })).toHaveCount(0);
});

test("DB-3: a relation can point to its own database", async ({ page }) => {
  await signIn(page);
  const { contacts } = await seed(page);
  await page.goto(`/p/${contacts.id}`);
  await addRelation(page, "Parent", `${contacts.title} (this database)`);
  await expect(page.getByRole("button", { name: contacts.title, exact: true })).toBeVisible();
  await toggleLink(page, "Parent of B", "A");
  const table = page.getByRole("table", { name: "Rows" });
  await expect(table.getByRole("group", { name: "Parent of B" }).getByRole("link", { name: "A" })).toBeVisible();
  await expect(table.getByRole("group", { name: `${contacts.title} of A` }).getByRole("link", { name: "B" })).toBeVisible();
});
