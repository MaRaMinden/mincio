import { expect, test, type Page } from "@playwright/test";
import { twoBrowsersOnOnePage } from "./helpers.ts";

// NF-4: an edit appears for others on the same page within 1 s (checked with CO-1's two-browser setup).
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "co-editing, desktop only");
});

const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });

/** Types `word` in `from` and returns the milliseconds until `to` shows it. */
async function propagation(from: Page, to: Page, word: string): Promise<number> {
  await body(from).click();
  await from.keyboard.press("End");
  await from.keyboard.type(` ${word}`);
  const start = Date.now();
  await expect(body(to)).toContainText(word, { timeout: 1000 });
  return Date.now() - start;
}

test("NF-4: an edit in one browser appears in the other within 1 s, in both directions", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOnePage(browser, `Latency ${Math.random().toString(36).slice(2, 8)}`);
  await body(a).click();
  await a.keyboard.type("Start");
  await expect(body(b)).toContainText("Start");
  const forth = await propagation(a, b, "alpha");
  const back = await propagation(b, a, "beta");
  console.log(`NF-4: A to B ${forth} ms, B to A ${back} ms`);
  expect(forth).toBeLessThanOrEqual(1000);
  expect(back).toBeLessThanOrEqual(1000);
});
