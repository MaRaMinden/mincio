import { expect, test } from "@playwright/test";
import { createPage, signIn } from "./helpers.ts";

test("SE-1: pressing Enter opens the selected hit", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "creating pages needs the sidebar; the search box is the same at phone width");
  await signIn(page);
  await createPage(page, "Search target alpha");
  await createPage(page, "Search target beta");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Search" })).toBeFocused();
  await page.keyboard.type("search target");
  const options = dialog.getByRole("option");
  await expect(options).toHaveCount(2);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  const name = (await options.nth(1).innerText()).split("\n")[0]!;
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]+$/);
  await expect(page.getByLabel("Page title")).toHaveValue(name);
});

test("SE-1: the search button opens the box and Escape closes it", async ({ page }, info) => {
  await signIn(page);
  if (info.project.name === "phone") await page.getByRole("button", { name: "Pages" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
