import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test("UI-1: at phone width the sidebar is hidden until Pages opens it, and Close or Escape hides it", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await signIn(page);
  const sidebar = page.getByRole("navigation", { name: "Pages" });
  const pages = page.getByRole("button", { name: "Pages" });
  await expect(sidebar).toBeHidden();
  await pages.click();
  await expect(sidebar).toBeVisible();
  await expect(pages).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(sidebar).toBeHidden();
  await pages.click();
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeHidden();
});

test("UI-1: at desktop width the sidebar always shows and there is no Pages button", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop layout");
  await signIn(page);
  await expect(page.getByRole("navigation", { name: "Pages" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pages" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Close" })).toBeHidden();
});

test("UI-1: at tablet width the sidebar shows beside the content, not above it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "wider than phone");
  await page.setViewportSize({ width: 768, height: 1024 });
  await signIn(page);
  const sidebar = await page.getByRole("navigation", { name: "Pages" }).boundingBox();
  const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
  expect(sidebar).not.toBeNull();
  expect(heading).not.toBeNull();
  expect(heading!.x).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width);
  expect(heading!.y).toBeLessThan(sidebar!.y + sidebar!.height);
  await expect(page.getByRole("button", { name: "Pages" })).toBeHidden();
});

test("UI-1: the sidebar has a search button below the app name", async ({ page }, info) => {
  await signIn(page);
  if (info.project.name === "phone") await page.getByRole("button", { name: "Pages" }).click();
  const sidebar = page.getByRole("navigation", { name: "Pages" });
  const search = sidebar.getByRole("button", { name: "Search", exact: true });
  await expect(search).toBeVisible();
  const brand = await sidebar.getByRole("link", { name: "mincio" }).boundingBox();
  const tree = await sidebar.getByRole("list", { name: "Page tree" }).or(sidebar.getByText("No pages yet")).boundingBox();
  const box = await search.boundingBox();
  expect(box!.y).toBeGreaterThan(brand!.y);
  expect(box!.y).toBeLessThan(tree!.y);
});

test("UI-1: at phone width the sidebar rows show their ··· without hover", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone layout");
  await signIn(page);
  await page.getByRole("button", { name: "Pages" }).click();
  await page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: "+ New page" }).click();
  await page.getByLabel("Page title").fill("Phone menu page");
  await page.getByLabel("Page title").press("Enter");
  await page.getByRole("button", { name: "Pages" }).click();
  const button = page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: "Page actions for Phone menu page" });
  await expect(button).toHaveCSS("opacity", "1");
  await button.click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
});

test("UI-1: a database column is as wide as its widest value and stops at 320 px", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
  await signIn(page);
  const id = () => crypto.randomUUID().replace(/^(.{14})4/, "$17");
  const post = async (m: Record<string, unknown>) => expect((await page.request.post("/api/mutations", { data: m })).ok()).toBe(true);
  const [db, short, long] = [id(), id(), id()];
  await post({ type: "database.create", id: db, parentId: null, title: `Widths ${Math.random().toString(36).slice(2, 8)}` });
  await post({ type: "property.create", id: short, databaseId: db, name: "Short", propertyType: "text" });
  await post({ type: "property.create", id: long, databaseId: db, name: "Long", propertyType: "text" });
  const row = id();
  await post({ type: "row.create", id: row, databaseId: db, title: "Ann" });
  await post({ type: "cell.set", rowId: row, propertyId: short, value: "ok" });
  await post({ type: "cell.set", rowId: row, propertyId: long, value: "x".repeat(200) + " end" });
  await page.goto(`/p/${db}`);
  const header = (name: string) => page.getByRole("table", { name: "Rows" }).getByRole("columnheader").filter({ hasText: name });
  const shortBox = (await header("Short").boundingBox())!;
  const longBox = (await header("Long").boundingBox())!;
  expect(shortBox.width).toBeLessThan(200);
  expect(longBox.width).toBeGreaterThan(300);
  expect(longBox.width).toBeLessThanOrEqual(321);
});

test("UI-1: the last table column (+ Add property) extends to the right edge of the table", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
  await signIn(page);
  const id = () => crypto.randomUUID().replace(/^(.{14})4/, "$17");
  const post = async (m: Record<string, unknown>) => expect((await page.request.post("/api/mutations", { data: m })).ok()).toBe(true);
  const db = id();
  await post({ type: "database.create", id: db, parentId: null, title: `Fill ${Math.random().toString(36).slice(2, 8)}` });
  await post({ type: "row.create", id: id(), databaseId: db, title: "Ann" });
  await page.goto(`/p/${db}`);
  const table = page.getByRole("table", { name: "Rows" });
  const add = (await table.locator("th.th-add").boundingBox())!;
  const wrap = (await table.boundingBox())!;
  expect(add.x + add.width).toBeGreaterThanOrEqual(wrap.x + wrap.width - 1);
  expect(wrap.width).toBeGreaterThan(500);
});

test("PG-1: a sidebar row's menu is drawn above the page content", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "sidebar hover menu, desktop only");
  await signIn(page);
  await page.getByRole("button", { name: "+ New database" }).click();
  await page.getByLabel("Page title").fill("Layer db");
  await page.getByLabel("Page title").press("Enter");
  const row = page.getByRole("navigation", { name: "Pages" }).locator(".tree-row").filter({ has: page.getByRole("link", { name: "Layer db", exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "Page actions for Layer db" }).click();
  const menu = page.getByRole("menuitem", { name: "Delete" });
  const box = (await menu.boundingBox())!;
  // The menu overlaps the Sort button's area only if it is on top of it.
  const topmost = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("[role=menu]") !== null, [box.x + 4, box.y + 4]);
  expect(topmost).toBe(true);
});
