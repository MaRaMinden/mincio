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
  const search = sidebar.getByRole("button", { name: "Search" });
  await expect(search).toBeVisible();
  const brand = await sidebar.getByRole("link", { name: "suction" }).boundingBox();
  const tree = await sidebar.getByRole("list", { name: "Page tree" }).or(sidebar.getByText("No pages yet")).boundingBox();
  const box = await search.boundingBox();
  expect(box!.y).toBeGreaterThan(brand!.y);
  expect(box!.y).toBeLessThan(tree!.y);
});
