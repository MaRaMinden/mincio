import { expect, test, type Page } from "@playwright/test";
import { createPage, dropFile, jpegFile, pasteFile, pngFile, signIn, svgFile } from "./helpers.ts";

// Pasting and dropping files are desktop actions, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "paste and drop, desktop only");
});

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;
const LIMIT_MESSAGE = "Only PNG and JPEG images up to 5 MB can be added.";

const images = (page: Page) => page.getByRole("textbox", { name: "Page body" }).locator("img");

/** The image is decoded by the browser, not just present in the markup. */
async function expectLoaded(page: Page, count: number) {
  await expect(images(page)).toHaveCount(count);
  await expect.poll(() => images(page).evaluateAll((all) => all.every((img) => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
}

test("PG-5: a pasted 4 MB PNG appears and is still there after a reload", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Images"));
  await pasteFile(page, pngFile("four.png", 1024));
  await expectLoaded(page, 1);
  const src = await images(page).first().getAttribute("src");
  expect(src).toMatch(/^\/files\/[0-9a-f-]{36}$/);
  // The page body is saved about 2 s after the last change.
  await page.waitForTimeout(2500);
  await page.reload();
  await expectLoaded(page, 1);
  await expect(images(page).first()).toHaveAttribute("src", src!);
});

test("PG-5: a dropped JPEG appears", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Dropped image"));
  await dropFile(page, jpegFile("small.jpg"));
  await expectLoaded(page, 1);
});

test("PG-5: a 6 MB PNG and an SVG are rejected with the message naming the limit", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Rejected images"));
  const alert = page.getByRole("alert");

  await pasteFile(page, pngFile("six.png", 1280));
  await expect(alert).toHaveText(new RegExp(LIMIT_MESSAGE));
  await alert.getByRole("button", { name: "Dismiss" }).click();
  await expect(alert).toHaveCount(0);

  await dropFile(page, svgFile("script.svg"));
  await expect(alert).toHaveText(new RegExp(LIMIT_MESSAGE));
  await expect(images(page)).toHaveCount(0);
});
