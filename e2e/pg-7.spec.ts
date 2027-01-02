import { expect, test, type Page } from "@playwright/test";
import type { Mutation } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createPage, signIn, twoBrowsersOnOnePage } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "backlinks, desktop only");
});

const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });
const linkedFrom = (page: Page) => page.getByRole("region", { name: "Linked from" });
const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`;

async function mutate(page: Page, m: Mutation) {
  const response = await page.request.post("/api/mutations", { data: m });
  expect(response.ok(), JSON.stringify(m)).toBe(true);
}

/** Types an @-link to `title` at the cursor. */
async function atLink(page: Page, title: string) {
  await page.keyboard.type(`@${title}`);
  await page.getByRole("listbox", { name: "Link to page" }).getByRole("option", { name: new RegExp(`^${title}`) }).click();
  await expect(body(page).getByRole("link", { name: title })).toBeVisible();
}

test("PG-7: adding an @-link to B in page A shows A under Linked from on B, opened in a second browser, within 3 s", async ({ browser }) => {
  const target = unique("Backlink target");
  const source = unique("Backlink source");
  const { a, b } = await twoBrowsersOnOnePage(browser, target);
  await createPage(a, source);
  await body(a).click();
  await expect(body(b)).toBeVisible();
  await expect(linkedFrom(b)).toHaveCount(0); // hidden without backlinks

  await atLink(a, target);
  await expect(linkedFrom(b).getByRole("link", { name: source, exact: true })).toBeVisible({ timeout: 3000 });

  // Removing the link hides the section again.
  await body(a).click();
  await a.keyboard.press("ControlOrMeta+a");
  await a.keyboard.press("Backspace");
  await expect(linkedFrom(b)).toHaveCount(0, { timeout: 3000 });
});

test("PG-7: rows and databases show Linked from too, below the body and the table", async ({ page }) => {
  await signIn(page);
  const [database, row] = [uuidv7(), uuidv7()];
  const [databaseTitle, rowTitle, source] = [unique("Partners"), unique("Acme"), unique("Minutes")];
  await mutate(page, { type: "database.create", id: database, parentId: null, title: databaseTitle });
  await mutate(page, { type: "row.create", id: row, databaseId: database, title: rowTitle });
  await createPage(page, source);
  await body(page).click();
  await atLink(page, databaseTitle);
  await atLink(page, rowTitle);

  for (const [id, above] of [[row, body(page)], [database, page.getByRole("region", { name: "Table" })]] as const) {
    await page.goto(`/p/${id}`);
    await expect(linkedFrom(page).getByRole("link", { name: source, exact: true })).toBeVisible();
    const [top, section] = [await above.boundingBox(), await linkedFrom(page).boundingBox()];
    expect(section!.y).toBeGreaterThanOrEqual(top!.y + top!.height);
  }
  await linkedFrom(page).getByRole("link", { name: source, exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue(source);
});

test("PG-7: the open list follows a linking row: its title, its database, the trash and a restore", async ({ page }) => {
  await signIn(page);
  const [database, row] = [uuidv7(), uuidv7()];
  const [databaseTitle, target] = [unique("People"), unique("Handbook")];
  await createPage(page, target);
  const targetUrl = page.url();
  await mutate(page, { type: "database.create", id: database, parentId: null, title: databaseTitle });
  await mutate(page, { type: "row.create", id: row, databaseId: database, title: "Jane" });
  await page.goto(`/p/${row}`);
  await body(page).click();
  await atLink(page, target);
  await page.goto(targetUrl);

  const item = linkedFrom(page).getByRole("listitem");
  await expect(item).toHaveText(`Jane · row in ${databaseTitle}`);
  await mutate(page, { type: "page.rename", id: row, title: "Jane Doe" });
  await expect(item).toHaveText(`Jane Doe · row in ${databaseTitle}`);
  await mutate(page, { type: "page.rename", id: database, title: `${databaseTitle} all` });
  await expect(item).toHaveText(`Jane Doe · row in ${databaseTitle} all`);
  await mutate(page, { type: "page.delete", id: row });
  await expect(linkedFrom(page)).toHaveCount(0);
  await mutate(page, { type: "page.restore", id: row });
  await expect(item).toHaveText(`Jane Doe · row in ${databaseTitle} all`);
});
