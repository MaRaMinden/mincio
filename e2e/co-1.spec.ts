import { expect, test, type Browser, type Page } from "@playwright/test";
import { createPage, signIn } from "./helpers.ts";

// Co-editing needs two browsers on one shared server, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "co-editing, desktop only");
});

/** A title no earlier run on the same server used, so repeated runs find their own page. */
const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;

const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });

/** Browser A (E2E Tester) creates a page; browser B (Cursor Tester) opens it from the sidebar. */
async function twoBrowsersOnOnePage(browser: Browser, title: string) {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b, "e2e-coeditor-account.json");
  await createPage(a, title);
  await b.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true }).click();
  await expect(b.getByLabel("Page title")).toHaveValue(title);
  return { a, b };
}

test("CO-1: two browsers type into the same paragraph at the same time; within 1 s both browsers show both texts", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOnePage(browser, unique("Co-edit"));
  await body(a).click();
  await a.keyboard.type("Shared: ");
  await expect(body(b)).toContainText("Shared:");

  await body(a).click();
  await a.keyboard.press("End");
  await body(b).click();
  await b.keyboard.press("End");
  await Promise.all([
    a.keyboard.type(" alpha from A", { delay: 20 }),
    b.keyboard.type(" beta from B", { delay: 20 }),
  ]);

  for (const page of [a, b]) {
    const paragraph = body(page).locator("p").first();
    await expect(paragraph).toContainText("alpha from A", { timeout: 1000 });
    await expect(paragraph).toContainText("beta from B", { timeout: 1000 });
    await expect(body(page).locator("p")).toHaveCount(1);
  }
});

test("CO-1: each browser shows the other's cursor labelled with their name", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOnePage(browser, unique("Co-edit cursors"));
  await body(a).click();
  await a.keyboard.type("Hello");
  await body(b).click();
  await b.keyboard.press("End");
  await b.keyboard.type(" there");
  await expect(body(a).getByText("Cursor Tester", { exact: true })).toBeVisible();
  await expect(body(b).getByText("E2E Tester", { exact: true })).toBeVisible();
});

test("CO-1: page text is still there after a reload", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Co-edit saved"));
  await body(page).click();
  await page.keyboard.type("Saved through Hocuspocus");
  await expect(body(page)).toContainText("Saved through Hocuspocus");
  await page.reload();
  await expect(body(page)).toContainText("Saved through Hocuspocus");
});
