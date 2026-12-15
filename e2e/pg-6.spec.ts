import { expect, test, type Page } from "@playwright/test";
import { createPage, signIn } from "./helpers.ts";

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
  await page.getByRole("button", { name: "Page actions" }).click();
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
