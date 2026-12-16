import { expect, test, type Page } from "@playwright/test";
import { createPage, openPageMenu, signIn } from "./helpers.ts";

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "@-links, desktop only");
});

const tree = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });
const idOf = (page: Page) => page.url().split("/p/")[1]!;

/** Creates "<target>" and "<source>" with an @-link to the target; leaves the source open. */
async function linkedPair(page: Page, target: string, source: string) {
  await createPage(page, target);
  const targetId = idOf(page);
  await createPage(page, source);
  await body(page).click();
  await page.keyboard.type(`@${target.slice(0, 8)}`);
  await page.getByRole("listbox", { name: "Link to page" }).getByRole("option", { name: new RegExp(`^${target}`) }).click();
  await expect(body(page).getByRole("link", { name: target })).toHaveAttribute("href", `/p/${targetId}`);
  return targetId;
}

async function deleteOpenPage(page: Page) {
  await openPageMenu(page, await page.getByLabel("Page title").inputValue());
  await page.getByRole("menuitem", { name: "Delete" }).click();
}

test("PG-4: picking a page from the @ list inserts a link whose text is the title and whose URL is /p/<id>", async ({ page }) => {
  await signIn(page);
  const targetId = await linkedPair(page, "Link target", "Link source");
  await expect(body(page).getByRole("link", { name: "Link target" })).toHaveAttribute("href", `/p/${targetId}`);
  // The body is saved about 2 s after the last change.
  await page.waitForTimeout(2500);
  await page.reload();
  await expect(body(page).getByRole("link", { name: "Link target" })).toHaveAttribute("href", `/p/${targetId}`);
});

test("PG-4: after the target is renamed, the existing link still opens it", async ({ page }) => {
  await signIn(page);
  const targetId = await linkedPair(page, "Old name", "Renamer source");
  await tree(page).getByRole("link", { name: "Old name", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Old name");
  await page.getByLabel("Page title").fill("New name");
  await page.getByLabel("Page title").press("Enter");
  await tree(page).getByRole("link", { name: "New name", exact: true }).waitFor();
  await tree(page).getByRole("link", { name: "Renamer source", exact: true }).click();
  const link = body(page).getByRole("link", { name: "Old name" });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/p/${targetId}$`));
  await expect(page.getByLabel("Page title")).toHaveValue("New name");
});

test("PG-4: a link to a trashed page opens the notice, and Restore brings the page back", async ({ page }) => {
  await signIn(page);
  await linkedPair(page, "Binned target", "Binned source");
  await tree(page).getByRole("link", { name: "Binned target", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Binned target");
  await deleteOpenPage(page);
  await expect(tree(page).getByRole("link", { name: "Binned target", exact: true })).toHaveCount(0);
  await tree(page).getByRole("link", { name: "Binned source", exact: true }).click();
  await body(page).getByRole("link", { name: "Binned target" }).click();
  await expect(page.getByText("This page is in the trash.")).toBeVisible();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Binned target");
  await expect(tree(page).getByRole("link", { name: "Binned target", exact: true })).toBeVisible();
});

test("PG-4: a link to a permanently deleted page opens Page not found", async ({ page }) => {
  await signIn(page);
  await linkedPair(page, "Purged target", "Purged source");
  await tree(page).getByRole("link", { name: "Purged target", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Purged target");
  await deleteOpenPage(page);
  await tree(page).getByRole("link", { name: "Trash", exact: true }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Delete Purged target permanently" }).click();
  await expect(page.getByRole("list", { name: "Trashed pages" }).getByRole("listitem").filter({ hasText: "Purged target" })).toHaveCount(0);
  await tree(page).getByRole("link", { name: "Purged source", exact: true }).click();
  await body(page).getByRole("link", { name: "Purged target" }).click();
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("PG-4: pasting a page URL inserts a link with the target's title", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Pasted target");
  const targetId = idOf(page);
  await createPage(page, "Paste source");
  await body(page).click();
  await body(page).evaluate((el, url) => {
    const data = new DataTransfer();
    data.setData("text/plain", url);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, `${new URL(page.url()).origin}/p/${targetId}`);
  await expect(body(page).getByRole("link", { name: "Pasted target" })).toHaveAttribute("href", `/p/${targetId}`);
});

test("PG-4: the @ list never offers the page being edited", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Selfish page");
  await createPage(page, "Selfish other");
  await tree(page).getByRole("link", { name: "Selfish page", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Selfish page");
  await body(page).click();
  await page.keyboard.type("@Selfish");
  const list = page.getByRole("listbox", { name: "Link to page" });
  await expect(list.getByRole("option", { name: /^Selfish other/ })).toBeVisible();
  await expect(list.getByRole("option", { name: /^Selfish page/ })).toHaveCount(0);
});

test("PG-4: clicking a page link opens it in the same tab and opens no new tab", async ({ page, context }) => {
  await signIn(page);
  const targetId = await linkedPair(page, "Same tab target", "Same tab source");
  const opened: string[] = [];
  context.on("page", (p) => opened.push(p.url()));
  await body(page).getByRole("link", { name: "Same tab target" }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${targetId}$`));
  await expect(page.getByLabel("Page title")).toHaveValue("Same tab target");
  await page.waitForTimeout(500);
  expect(opened).toEqual([]);
  expect(context.pages()).toHaveLength(1);
});

test("PG-4: clicking an external link opens a new tab and the page stays open", async ({ page, context }) => {
  await signIn(page);
  await context.route("https://example.test/**", (route) => route.fulfill({ body: "<title>external</title>", contentType: "text/html" }));
  await createPage(page, "External source");
  const here = page.url();
  await body(page).click();
  await page.keyboard.type("see https://example.test/x ");
  const link = body(page).getByRole("link", { name: "https://example.test/x" });
  await expect(link).toBeVisible();
  const [opened] = await Promise.all([context.waitForEvent("page"), link.click()]);
  expect(opened.url()).toContain("https://example.test/x");
  expect(page.url()).toBe(here);
});
