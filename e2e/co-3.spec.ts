import { expect, test, type Page } from "@playwright/test";
import { twoBrowsersOnOneDatabase } from "./helpers.ts";

// Live updates need two browsers on one shared server, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "live updates, desktop only");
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

// Fresh ids for every seed, so each test has its own database and rows on the shared server.
const ids = { note: "", status: "", acme: "", beta: "" };

/** A database with a text property "Note", a select property "Status" and the rows Acme and Beta. */
async function seed(a: Page) {
  const database = id();
  Object.assign(ids, { note: id(), status: id(), acme: id(), beta: id() });
  await mutate(a, { type: "database.create", id: database, parentId: null, title: `Live ${Math.random().toString(36).slice(2, 8)}` });
  await mutate(a, { type: "property.create", id: ids.note, databaseId: database, name: "Note", propertyType: "text" });
  await mutate(a, { type: "property.create", id: ids.status, databaseId: database, name: "Status", propertyType: "select" });
  await mutate(a, { type: "row.create", id: ids.acme, databaseId: database, title: "Acme" });
  await mutate(a, { type: "row.create", id: ids.beta, databaseId: database, title: "Beta" });
  return database;
}

const table = (page: Page) => page.getByRole("table", { name: "Rows" });
const props = (page: Page) => page.getByRole("region", { name: "Properties" });

async function setNote(page: Page, value: string) {
  const cell = table(page).getByLabel("Note of Acme");
  await cell.fill(value);
  await cell.press("Enter");
}

test("CO-3: a cell edited in browser A shows its new value in browser B's table within 1 s", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOneDatabase(browser, seed);
  await expect(table(b).getByLabel("Note of Acme")).toHaveValue("");
  await setNote(a, "Call back");
  await expect(table(b).getByLabel("Note of Acme")).toHaveValue("Call back", { timeout: 1000 });
});

test("CO-3: a cell edited in browser A shows its new value on browser B's row page within 1 s", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOneDatabase(browser, seed);
  await b.goto(`/p/${ids.acme}`);
  await expect(props(b).getByLabel("Note of Acme")).toHaveValue("");
  await setNote(a, "Row page live");
  await expect(props(b).getByLabel("Note of Acme")).toHaveValue("Row page live", { timeout: 1000 });
});

test("CO-3: a row and a property added in browser A appear in browser B's table and row page within 1 s", async ({ browser }) => {
  const { a, b, database } = await twoBrowsersOnOneDatabase(browser, seed);
  await expect(table(b).getByRole("link", { name: "Acme" })).toBeVisible();
  const row = id();
  await mutate(a, { type: "row.create", id: row, databaseId: database, title: "Gamma" });
  await expect(table(b).getByRole("link", { name: "Gamma" })).toBeVisible({ timeout: 1000 });

  await b.goto(`/p/${ids.acme}`);
  await expect(props(b).getByLabel("Note of Acme")).toBeVisible();
  await mutate(a, { type: "property.create", id: id(), databaseId: database, name: "Priority", propertyType: "text" });
  await expect(props(b).getByLabel("Priority of Acme")).toBeVisible({ timeout: 1000 });
  await b.goBack();
  await expect(table(b).getByRole("button", { name: "Priority", exact: true })).toBeVisible();
});

test("CO-3: when two browsers save the same cell, the later save wins in both without a warning", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOneDatabase(browser, seed);
  await setNote(a, "first");
  await expect(table(b).getByLabel("Note of Acme")).toHaveValue("first", { timeout: 1000 });
  await setNote(b, "second");
  await expect(table(a).getByLabel("Note of Acme")).toHaveValue("second", { timeout: 1000 });
  await expect(table(b).getByLabel("Note of Acme")).toHaveValue("second");
  await expect(a.getByRole("alert")).toHaveCount(0);
  await expect(b.getByRole("alert")).toHaveCount(0);
});

test("CO-3: a change from browser A does not clear what browser B is typing in a cell", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOneDatabase(browser, seed);
  const cellB = table(b).getByLabel("Note of Acme");
  await cellB.click();
  await cellB.pressSequentially("typing in B");
  await setNote(a, "saved by A");
  // A's save arrives in B's other cells and rows (the second row stays untouched) while B keeps its text.
  await a.waitForTimeout(1500);
  await expect(cellB).toHaveValue("typing in B");
  await cellB.press("Enter");
  await expect(cellB).toHaveValue("typing in B");
  await expect(table(a).getByLabel("Note of Acme")).toHaveValue("typing in B", { timeout: 1000 });
});

test("CO-3: switching to another window does not save what is typed in a cell", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOneDatabase(browser, seed);
  const cellB = table(b).getByLabel("Note of Acme");
  await cellB.click();
  await cellB.pressSequentially("not saved yet");
  // Another window taking focus blurs the input while the document has no focus.
  await cellB.evaluate((el) => {
    document.hasFocus = () => false;
    (el as HTMLInputElement).blur();
  });
  await a.waitForTimeout(1000);
  await expect(table(a).getByLabel("Note of Acme")).toHaveValue("");
  await expect(cellB).toHaveValue("not saved yet");
  // Back in the window, leaving the cell for real saves it.
  await b.evaluate(() => delete (document as { hasFocus?: unknown }).hasFocus);
  await cellB.focus();
  await b.getByText("2 rows").click();
  await expect(table(a).getByLabel("Note of Acme")).toHaveValue("not saved yet", { timeout: 1000 });
});
