import { expect, test } from "@playwright/test";
import { createPage, pasteFile, pngFile, signIn } from "./helpers.ts";

// Pasting and dropping files are desktop actions, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "paste and drop, desktop only");
});

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;

// PG-2 · Editor elements. This file starts with the image element (PG-5); the
// other elements of PG-2 add their own tests here.

test("PG-2: an image is unchanged after a reload", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Image element"));
  await pasteFile(page, pngFile("small.png", 64));
  const img = page.getByRole("textbox", { name: "Page body" }).locator("img");
  await expect(img).toHaveCount(1);
  const src = await img.getAttribute("src");
  await page.waitForTimeout(2500);
  await page.reload();
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute("src", src!);
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(64);
});
