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

// DB-3: the picker's keyboard use and "+ Create", and relation cells in the table (issue 91).

/** Contacts with rows A and B, a Company column on them, and an open picker on A's row page. */
async function openPicker(page: Page) {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  await page.goto(`/p/${contacts.rows.A}`);
  const cell = page.getByRole("region", { name: "Properties" }).getByRole("group", { name: "Company of A" });
  await cell.getByRole("button", { name: "Edit links" }).click();
  const picker = page.getByRole("dialog", { name: "Company of A" });
  const find = picker.getByLabel("Find a row");
  await expect(picker.getByRole("checkbox")).toHaveCount(2);
  return { contacts, companies, company, cell, picker, find };
}

const titles = async (page: Page, databaseId: string) =>
  ((await (await page.request.get(`/api/databases/${databaseId}/rows`)).json()) as { rows: { title: string }[] }).rows.map((r) => r.title);

/** The bodies of the mutations the page sends from now on. */
function sentMutations(page: Page) {
  const sent: { type: string }[] = [];
  page.on("request", (r) => r.url().endsWith("/api/mutations") && sent.push(r.postDataJSON()));
  return sent;
}

test("DB-3: in the picker the arrow keys move the highlight and Enter ticks and unticks", async ({ page }) => {
  const { cell, picker, find } = await openPicker(page);
  const current = picker.locator('[aria-current="true"]');
  await expect(current).toHaveText("X");
  await find.press("ArrowDown");
  await expect(current).toHaveText("Y");
  await find.press("ArrowDown");
  await expect(current).toHaveText("Y");
  await find.press("Enter");
  await expect(picker.getByRole("checkbox", { name: "Y", exact: true })).toBeChecked();
  await expect(cell.getByRole("link", { name: "Y" })).toBeVisible();
  await expect(find).toBeFocused();
  await find.press("Enter");
  await expect(picker.getByRole("checkbox", { name: "Y", exact: true })).not.toBeChecked();
  await expect(cell.getByRole("link")).toHaveCount(0);
  await find.press("ArrowUp");
  await expect(current).toHaveText("X");
});

test("DB-3: with no exact match the picker offers to create the row and link it; a double Enter creates one row", async ({ page }) => {
  const { companies, cell, picker, find } = await openPicker(page);
  const create = picker.getByRole("button", { name: /^\+ Create / });
  await expect(create).toHaveCount(0);
  await find.fill(" x ");
  await expect(picker.getByRole("checkbox")).toHaveCount(1);
  await expect(create).toHaveCount(0);

  await find.fill("  Acme ");
  await expect(create).toHaveText(`+ Create 'Acme' in ${companies.title}`);
  await expect(picker.locator('[aria-current="true"]')).toHaveText(`+ Create 'Acme' in ${companies.title}`);
  const sent = sentMutations(page);
  await find.press("Enter");
  await find.press("Enter");
  await expect(picker.getByRole("checkbox", { name: "Acme", exact: true })).toBeChecked();
  await expect(create).toHaveCount(0);
  await expect(cell.getByRole("link", { name: "Acme" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(picker.getByRole("checkbox", { name: "Acme", exact: true })).toBeChecked();
  expect(sent.map((m) => m.type)).toEqual(["row.create", "relation.link"]);
  expect((await titles(page, companies.id)).filter((t) => t === "Acme")).toHaveLength(1);

  // With matches that are not exact, "+ Create" is last and the arrows reach it.
  await find.fill("Acm");
  await expect(picker.getByRole("listitem")).toHaveCount(2);
  await find.press("ArrowDown");
  await find.press("Enter");
  await expect(cell.getByRole("link", { name: "Acm", exact: true })).toBeVisible();
});

test("DB-3: offline, creating from the picker sends neither the row nor the link", async ({ page, context }) => {
  const { companies, picker, find } = await openPicker(page);
  await find.fill("Nowhere");
  const sent = sentMutations(page);
  await context.setOffline(true);
  await find.press("Enter");
  await expect(page.getByRole("alert")).toContainText("You are offline. The change was not saved.");
  await expect(picker.getByRole("checkbox")).toHaveCount(0);
  await context.setOffline(false);
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
  expect(await titles(page, companies.id)).not.toContain("Nowhere");
});

test("DB-3: when the server refuses a new row from the picker, no link is sent", async ({ page }) => {
  const { cell, picker, find } = await openPicker(page);
  await page.route("**/api/mutations", async (route) => {
    if (route.request().postDataJSON().type !== "row.create") return route.continue();
    // Late enough for the link to be waiting behind it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({ status: 400, json: { error: "The database for this row is full." } });
  });
  const sent = sentMutations(page);
  await find.fill("Refused");
  await find.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/The database for this row is full\./);
  await expect(picker.getByRole("checkbox", { name: "Refused" })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: /^\+ Create / })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("alert")).toHaveText(/The database for this row is full\./);
  expect(sent.map((m) => m.type)).toEqual(["row.create"]);
  await expect(cell.getByRole("link")).toHaveCount(0);
});

test("DB-3: when the server refuses a link, its box is unticked again", async ({ page }) => {
  const { picker, find } = await openPicker(page);
  await page.route("**/api/mutations", (route) => route.fulfill({ status: 400, json: { error: "That link is not possible." } }));
  await find.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/That link is not possible\./);
  await expect(picker.getByRole("checkbox", { name: "X", exact: true })).not.toBeChecked();
});

/** Contacts whose row A links to two companies with long names; row B links to none. */
async function linkedTable(page: Page) {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  for (const [rowId, title] of [[companies.rows.X, "Amalgamated Widget Works of Hamburg"], [companies.rows.Y, "Baltic Sea Timber Cooperative"]] as const) {
    await mutate(page, { type: "page.rename", id: rowId, title });
    await mutate(page, { type: "relation.link", propertyId: company, rowId: contacts.rows.A, targetRowId: rowId });
  }
  await page.goto(`/p/${contacts.id}`);
  const table = page.getByRole("table", { name: "Rows" });
  return { table, a: table.getByRole("group", { name: "Company of A" }), b: table.getByRole("group", { name: "Company of B" }) };
}

const opacity = (l: import("@playwright/test").Locator) => l.evaluate((e) => getComputedStyle(e).opacity);

test("DB-3: relation cells show accent links with the comma after each, and Edit on row hover and keyboard focus without moving anything", async ({ page }) => {
  const { table, a, b } = await linkedTable(page);
  const links = a.getByRole("link");
  await expect(links).toHaveCount(2);
  expect(await links.first().evaluate((e) => getComputedStyle(e).color)).toBe("rgb(59, 111, 212)");
  // Each item is one unbreakable start: the comma follows its own link, none leads the next.
  const items = await links.evaluateAll((all) => all.map((l) => l.parentElement!.textContent));
  expect(items).toEqual(["Amalgamated Widget Works of Hamburg,", "Baltic Sea Timber Cooperative"]);

  const edit = a.getByRole("button", { name: "Edit links" });
  const add = b.getByRole("button", { name: "Edit links" });
  await page.mouse.move(0, 0);
  expect(await opacity(edit)).toBe("0");
  expect(await opacity(add)).toBe("0");
  const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: "A", exact: true }) });
  const before = [await row.boundingBox(), await a.boundingBox()];
  await row.hover();
  expect(await opacity(edit)).toBe("1");
  expect(await opacity(add)).toBe("0");
  expect([await row.boundingBox(), await a.boundingBox()]).toEqual(before);
  await page.mouse.move(0, 0);

  await links.last().focus();
  await page.keyboard.press("Tab");
  await expect(edit).toBeFocused();
  expect(await opacity(edit)).toBe("1");
  expect([await row.boundingBox(), await a.boundingBox()]).toEqual(before);
});

test("DB-3: a relation column is as wide as its links, so a short link and Edit share one line", async ({ page }) => {
  await signIn(page);
  const { contacts, companies } = await seed(page);
  const company = id();
  await mutate(page, { type: "relation.create", id: company, pairId: id(), databaseId: contacts.id, targetDatabaseId: companies.id, name: "Company" });
  for (const target of [companies.rows.X, companies.rows.Y]) await mutate(page, { type: "relation.link", propertyId: company, rowId: contacts.rows.A, targetRowId: target });
  await page.goto(`/p/${contacts.id}`);
  const cell = page.getByRole("table", { name: "Rows" }).getByRole("group", { name: "Company of A" });
  await expect(cell.getByRole("link")).toHaveCount(2);
  const middle = async (l: import("@playwright/test").Locator) => {
    const box = (await l.boundingBox())!;
    return box.y + box.height / 2;
  };
  const line = await middle(cell.getByRole("link").first());
  expect(Math.abs((await middle(cell.getByRole("link").last())) - line)).toBeLessThan(5);
  expect(Math.abs((await middle(cell.getByRole("button", { name: "Edit links" }))) - line)).toBeLessThan(5);
});

test("DB-3: on a touch screen Edit and + Link always show in relation cells", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  const { a, b } = await linkedTable(page);
  await expect(a.getByRole("button", { name: "Edit links" })).toBeVisible();
  expect(await opacity(a.getByRole("button", { name: "Edit links" }))).toBe("1");
  expect(await opacity(b.getByRole("button", { name: "Edit links" }))).toBe("1");
  await context.close();
});
