import { expect, test, type Page } from "@playwright/test";
import { createPage, signIn } from "./helpers.ts";

// Typing and pasting, desktop only like the other editor specs.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "keyboard input, desktop only");
});

const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });

async function newPage(page: Page, name: string) {
  await signIn(page);
  await createPage(page, `${name} ${Math.random().toString(36).slice(2, 8)}`);
  await body(page).click();
}

test('PG-3: "# ", "## " and "### " at the start of a line become headings 1, 2 and 3 and the characters disappear', async ({ page }) => {
  await newPage(page, "Md headings");
  for (const level of [1, 2, 3]) {
    await page.keyboard.type(`${"#".repeat(level)} Heading ${level}`);
    await page.keyboard.press("Enter");
  }
  for (const level of [1, 2, 3]) await expect(body(page).locator(`h${level}`)).toHaveText(`Heading ${level}`);
  await expect(body(page)).not.toContainText("#");
});

test('PG-3: "- " becomes a bullet list', async ({ page }) => {
  await newPage(page, "Md bullets");
  await page.keyboard.type("- one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect(body(page).locator("ul > li")).toHaveCount(2);
  await expect(body(page)).not.toContainText("- ");
});

test('PG-3: "1. " becomes a numbered list', async ({ page }) => {
  await newPage(page, "Md numbers");
  await page.keyboard.type("1. one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect(body(page).locator("ol > li")).toHaveCount(2);
  await expect(body(page)).not.toContainText("1.");
});

test('PG-3: "[] " becomes a task list', async ({ page }) => {
  await newPage(page, "Md tasks");
  await page.keyboard.type("[] todo");
  await expect(body(page).locator('ul[data-type="taskList"] > li')).toHaveCount(1);
  await expect(body(page).getByRole("checkbox")).not.toBeChecked();
  await expect(body(page)).not.toContainText("[");
});

test("PG-3: three backticks become a code block", async ({ page }) => {
  await newPage(page, "Md code");
  await page.keyboard.type("```");
  await page.keyboard.type("let x = 1;");
  await expect(body(page).locator("pre > code")).toHaveText("let x = 1;");
  await expect(body(page)).not.toContainText("`");
});

test('PG-3: "---" becomes a divider', async ({ page }) => {
  await newPage(page, "Md divider");
  await page.keyboard.type("---");
  await expect(body(page).locator("hr")).toHaveCount(1);
  await expect(body(page)).not.toContainText("--");
});

test('PG-3: "**bold**" and "*italic*" become bold and italic and the asterisks disappear', async ({ page }) => {
  await newPage(page, "Md marks");
  await page.keyboard.type("**strong** and *slanted* ");
  await expect(body(page).locator("strong")).toHaveText("strong");
  await expect(body(page).locator("em")).toHaveText("slanted");
  await expect(body(page)).not.toContainText("*");
});

test("PG-3: pasted Markdown turns into PG-2 elements", async ({ page }) => {
  await newPage(page, "Md paste");
  const markdown = [
    "# Pasted heading",
    "",
    "Some **bold** text and [a link](https://example.com/x).",
    "",
    "- item",
    "",
    "- [ ] task",
    "",
    "```",
    "code",
    "```",
    "",
    "---",
    "",
    "| a | b |",
    "| - | - |",
    "| cell | other |",
  ].join("\n");
  await body(page).evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, markdown);
  await expect(body(page).locator("h1")).toHaveText("Pasted heading");
  await expect(body(page).locator("strong")).toHaveText("bold");
  await expect(body(page).locator('a[href="https://example.com/x"]')).toHaveText("a link");
  await expect(body(page).locator("ul:not([data-type]) > li")).toHaveCount(1);
  await expect(body(page).locator('ul[data-type="taskList"] > li')).toHaveCount(1);
  await expect(body(page).locator("pre > code")).toHaveText("code");
  await expect(body(page).locator("hr")).toHaveCount(1);
  await expect(body(page)).toContainText("cell");
  await expect(body(page).locator("table")).toHaveCount(0);
  await expect(body(page)).not.toContainText("# Pasted");
});
