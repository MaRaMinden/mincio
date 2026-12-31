import { expect, test, type Page } from "@playwright/test";
import { createPage, openPageMenu, signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "trash behaviour, desktop only");
});

const tree = (page: Page) => page.getByRole("navigation", { name: "Pages" });

/** Creates "<name>" with two sub-pages and deletes it from its page menu. */
async function createAndDelete(page: Page, name: string) {
  await createPage(page, name);
  await createPage(page, `${name} one`, { sub: true });
  await tree(page).getByRole("link", { name: name, exact: true }).click();
  await createPage(page, `${name} two`, { sub: true });
  await tree(page).getByRole("link", { name: name, exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue(name);
  await openPageMenu(page, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(tree(page).getByRole("link", { name: name, exact: true })).toHaveCount(0);
}

test("PG-6: deleting a page with two sub-pages removes all three from the tree", async ({ page }) => {
  await signIn(page);
  await createAndDelete(page, "Gone trio");
  for (const title of ["Gone trio", "Gone trio one", "Gone trio two"]) {
    await expect(tree(page).getByRole("link", { name: title, exact: true })).toHaveCount(0);
  }
  await tree(page).getByRole("link", { name: "Trash" }).click();
  await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Trashed pages" }).getByRole("listitem").filter({ hasText: "Gone trio" })).toHaveCount(1);
});

test("PG-6: restoring from the trash brings all three back at their old place", async ({ page }) => {
  await signIn(page);
  await createAndDelete(page, "Back trio");
  await tree(page).getByRole("link", { name: "Trash" }).click();
  await page.getByRole("button", { name: "Restore Back trio" }).click();
  await expect(page.getByRole("list", { name: "Trashed pages" }).getByRole("listitem").filter({ hasText: "Back trio" })).toHaveCount(0);
  await tree(page).getByRole("link", { name: "Back trio", exact: true }).click();
  // The sub-pages are below their parent again.
  for (const title of ["Back trio one", "Back trio two"]) {
    await expect(tree(page).getByRole("link", { name: title, exact: true })).toBeVisible();
  }
});

test("PG-6: deleting permanently removes the page from the trash", async ({ page }) => {
  await signIn(page);
  await createAndDelete(page, "Purge trio");
  await tree(page).getByRole("link", { name: "Trash" }).click();
  const entry = page.getByRole("list", { name: "Trashed pages" }).getByRole("listitem").filter({ hasText: "Purge trio" });
  await expect(entry).toHaveCount(1);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Delete Purge trio permanently" }).click();
  await expect(entry).toHaveCount(0);
  await page.reload();
  await page.getByRole("heading", { name: "Trash" }).waitFor();
  await expect(page.getByText("Purge trio")).toHaveCount(0);
});

// PG-6: the line that says something was moved to the trash, with Undo (issue 91).
const trashed = (page: Page) => page.getByRole("status").filter({ hasText: "moved to trash" });
const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`;

async function deletePage(page: Page, name: string) {
  await openPageMenu(page, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
}

/** Opens a new database with rows of the given names, and returns a delete for one of them. */
async function database(page: Page, rows: string[]) {
  await page.getByRole("button", { name: "+ New database" }).click();
  await page.getByLabel("Page title").fill(unique("Undo database"));
  const url = page.url();
  for (const name of rows) {
    await page.getByRole("button", { name: "+ New row" }).first().click();
    // Wait for the new row before typing, or a slow browser renames the database instead.
    await page.waitForURL((to) => to.href !== url);
    await expect(page.getByLabel("Page title")).toHaveValue("");
    await page.getByLabel("Page title").fill(name);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText(name);
    await page.goto(url);
  }
  const link = (name: string) => page.getByRole("table", { name: "Rows" }).getByRole("link", { name, exact: true });
  await expect(link(rows.at(-1)!)).toBeVisible();
  const remove = async (name: string) => {
    await page.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
  };
  return { link, remove };
}

test("PG-6: deleting a page from the sidebar says so, and Undo brings it back", async ({ page }) => {
  await signIn(page);
  const name = unique("Undo page");
  await createPage(page, name);
  await deletePage(page, name);
  await expect(trashed(page)).toContainText(`'${name}' moved to trash · Undo`);
  await expect(tree(page).getByRole("link", { name, exact: true })).toHaveCount(0);
  await trashed(page).getByRole("button", { name: "Undo" }).click();
  await expect(tree(page).getByRole("link", { name, exact: true })).toBeVisible();
  await expect(trashed(page)).toHaveCount(0);
});

test("PG-6: a row deleted from the table has the same Undo, and only the latest delete has a line", async ({ page }) => {
  await signIn(page);
  const { link, remove } = await database(page, ["First", "Second"]);
  await remove("First");
  await expect(trashed(page)).toContainText("'First' moved to trash");
  await remove("Second");
  await expect(trashed(page)).toHaveCount(1);
  await expect(trashed(page)).toContainText("'Second' moved to trash");
  await trashed(page).getByRole("button", { name: "Undo" }).click();
  await expect(link("Second")).toBeVisible();
  await expect(link("First")).toHaveCount(0);
});

test("PG-6: the line stays while hovered or focused and goes away by itself otherwise", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  const name = unique("Undo timing");
  await createPage(page, name);
  await deletePage(page, name);
  await expect(trashed(page)).toBeVisible();
  await page.clock.fastForward(8_000);
  await expect(trashed(page)).toBeVisible();
  await trashed(page).hover();
  await page.clock.fastForward(60_000);
  await expect(trashed(page)).toBeVisible();
  await trashed(page).getByRole("button", { name: "Undo" }).focus();
  await page.mouse.move(0, 0);
  await page.clock.fastForward(60_000);
  await expect(trashed(page)).toBeVisible();
  await page.getByRole("button", { name: "+ New page" }).focus();
  await page.clock.fastForward(11_000);
  await expect(trashed(page)).toHaveCount(0);
});

test("PG-6: a delete refused offline shows no line, a delete the server refuses removes it, and a refused Undo says why", async ({ page, context }) => {
  await signIn(page);
  const { remove, link } = await database(page, ["Kept"]);
  await context.setOffline(true);
  await remove("Kept");
  await expect(page.getByRole("alert")).toContainText("You are offline");
  await expect(trashed(page)).toHaveCount(0);
  await context.setOffline(false);

  let refuse = "page.delete";
  await page.route("**/api/mutations", async (route) => {
    if (route.request().postDataJSON().type !== refuse) return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fulfill({ status: 400, json: { error: `Refused ${refuse}.` } });
  });
  await remove("Kept");
  await expect(trashed(page)).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Refused page.delete.");
  await expect(trashed(page)).toHaveCount(0);
  await expect(link("Kept")).toBeVisible();

  refuse = "page.restore";
  await remove("Kept");
  await expect(link("Kept")).toHaveCount(0);
  await trashed(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("alert")).toContainText("Refused page.restore.");
});

test("PG-6: an open row page says so when someone else trashes the row, and comes back when it is restored", async ({ page, browser }) => {
  await signIn(page);
  const { link, remove } = await database(page, ["Shared row"]);
  const other = await (await browser.newContext()).newPage();
  await signIn(other, "e2e-coeditor-account.json");
  await other.goto((await link("Shared row").getAttribute("href"))!);
  await expect(other.getByRole("textbox", { name: "Page body" })).toBeVisible();
  await remove("Shared row");
  await expect(other.getByText("This page is in the trash.")).toBeVisible();
  await expect(other.getByRole("textbox", { name: "Page body" })).toHaveCount(0);
  await other.getByRole("button", { name: "Restore" }).click();
  await expect(other.getByRole("textbox", { name: "Page body" })).toBeVisible();
  await expect(link("Shared row")).toBeVisible();
});
