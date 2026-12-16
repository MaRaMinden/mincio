import { expect, test } from "@playwright/test";
import { createPage, openPageMenu, signIn, topLevelTitles } from "./helpers.ts";

// The page tree behaves the same at every width, and all tests share one
// server, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "tree behaviour, desktop only");
});

test('PG-1: creating "beta", "Alpha" and "gamma" at the top level shows Alpha, beta, gamma', async ({ page }) => {
  await signIn(page);
  for (const title of ["beta", "Alpha", "gamma"]) await createPage(page, title);
  const ours = (await topLevelTitles(page)).filter((t) => ["Alpha", "beta", "gamma"].includes(t));
  expect(ours).toEqual(["Alpha", "beta", "gamma"]);
  // The order survives a reload, so it comes from the server too.
  await page.reload();
  await page.getByRole("link", { name: "Alpha", exact: true }).waitFor();
  expect((await topLevelTitles(page)).filter((t) => ["Alpha", "beta", "gamma"].includes(t))).toEqual(["Alpha", "beta", "gamma"]);
});

test('PG-1: the "Move to…" picker never offers the page itself or its sub-pages', async ({ page }) => {
  await signIn(page);
  await createPage(page, "Picker other");
  await createPage(page, "Picker parent");
  await createPage(page, "Picker child", { sub: true });
  await createPage(page, "Picker grandchild", { sub: true });
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Picker parent", exact: true }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Picker parent");

  await openPageMenu(page, "Picker parent");
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  const picker = page.getByRole("dialog", { name: "Move to…" });
  await expect(picker.getByRole("button", { name: "Picker other", exact: true })).toBeVisible();
  const offered = await picker.getByRole("button").allTextContents();
  expect(offered.some((t) => t.startsWith("Picker parent"))).toBe(false);
  expect(offered.some((t) => t.startsWith("Picker child"))).toBe(false);
  expect(offered.some((t) => t.startsWith("Picker grandchild"))).toBe(false);

  // From the grandchild, its ancestors are offered, but not the grandchild itself.
  await page.keyboard.press("Escape");
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Picker grandchild", exact: true }).click();
  await openPageMenu(page, "Picker grandchild");
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await expect(picker.getByRole("button", { name: "Top level" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Picker parent", exact: true })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Picker child · Picker parent" })).toBeVisible();
  expect((await picker.getByRole("button").allTextContents()).some((t) => t.startsWith("Picker grandchild"))).toBe(false);
});

test("PG-1: a move made in browser A appears in browser B within 1 s, without reloading", async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b);
  await createPage(a, "Sync mover");
  await createPage(a, "Sync target");
  const treeB = b.getByRole("navigation", { name: "Pages" });
  // B learns about the new pages through change events, too.
  await expect(treeB.getByRole("link", { name: "Sync target", exact: true })).toBeVisible();
  expect(await topLevelTitles(b)).toContain("Sync mover");

  await a.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Sync mover", exact: true }).click();
  await openPageMenu(a, "Sync mover");
  await a.getByRole("menuitem", { name: "Move to…" }).click();
  await a.getByRole("dialog", { name: "Move to…" }).getByRole("button", { name: "Sync target", exact: true }).click();

  await expect(treeB.getByRole("button", { name: "Expand Sync target" })).toBeVisible({ timeout: 1000 });
  expect(await topLevelTitles(b)).not.toContain("Sync mover");
  await treeB.getByRole("button", { name: "Expand Sync target" }).click();
  await expect(treeB.getByRole("link", { name: "Sync mover", exact: true })).toBeVisible();
});

test("PG-1: hovering a sidebar row shows its ··· menu with New sub-page, New sub-database, Move to… and Delete, and the page bar has no ··· menu", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Menu page");
  await expect(page.getByRole("banner").getByRole("button", { name: /^Page actions/ })).toHaveCount(0);
  const row = page.getByRole("navigation", { name: "Pages" }).locator(".tree-row").filter({ has: page.getByRole("link", { name: "Menu page", exact: true }) });
  const button = row.getByRole("button", { name: "Page actions for Menu page" });
  await row.hover();
  await expect(button).toHaveCSS("opacity", "1");
  await button.click();
  for (const name of ["New sub-page", "New sub-database", "Move to…", "Delete"]) await expect(page.getByRole("menuitem", { name })).toBeVisible();
});

test("PG-1: deleting a page from the sidebar while another page is open leaves that page open", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Doomed page");
  await createPage(page, "Staying page");
  await openPageMenu(page, "Doomed page");
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Doomed page", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Page title")).toHaveValue("Staying page");
});
