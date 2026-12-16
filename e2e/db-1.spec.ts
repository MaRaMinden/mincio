import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
});

test("DB-1: create a database, add a row, open it and write in its body; after a reload the body is there and the row's title matches the table", async ({ page }) => {
  await signIn(page);
  const name = `Contacts ${Math.random().toString(36).slice(2, 8)}`;
  await page.getByRole("button", { name: "+ New database" }).click();
  await page.waitForURL(/\/p\//);
  await page.getByLabel("Page title").fill(name);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name, exact: true }).waitFor();
  await expect(page.getByRole("table", { name: "Rows" })).toBeVisible();

  await page.getByRole("button", { name: "+ New row" }).first().click();
  await page.waitForURL(/\/p\//);
  await expect(page.getByRole("region", { name: "Properties" })).toBeVisible();
  const title = page.getByLabel("Page title");
  await expect(title).toHaveValue("");
  await title.fill("Jana Weber");
  await title.press("Enter");
  const body = page.getByRole("textbox", { name: "Page body" });
  await body.click();
  await page.keyboard.type("Met at the open day");
  await page.waitForTimeout(2500); // Hocuspocus saves about 2 s after the last change
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Page body" })).toContainText("Met at the open day");
  await expect(page.getByLabel("Page title")).toHaveValue("Jana Weber");

  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name }).click();
  await expect(page.getByRole("table", { name: "Rows" }).getByRole("link", { name: "Jana Weber", exact: true })).toBeVisible();
  // The row is not in the sidebar tree.
  await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Jana Weber" })).toHaveCount(0);
});
