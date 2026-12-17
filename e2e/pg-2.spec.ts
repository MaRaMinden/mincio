import { expect, test, type Locator, type Page } from "@playwright/test";
import { createPage, pasteFile, pngFile, signIn } from "./helpers.ts";

// The element shortcuts are keyboard shortcuts, so these run in the desktop project only.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "keyboard shortcuts, desktop only");
});

const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });

async function newPage(page: Page, name: string) {
  await signIn(page);
  await createPage(page, `${name} ${Math.random().toString(36).slice(2, 8)}`);
  await body(page).click();
}

/** The body's HTML once the text is in; after the reload it must be identical (Hocuspocus saves about 2 s after the last change). */
async function expectSurvivesReload(page: Page, element: (editor: Locator) => Locator) {
  await expect(element(body(page)).first()).toBeVisible();
  const before = await body(page).innerHTML();
  await page.waitForTimeout(2500);
  await page.reload();
  await expect(element(body(page)).first()).toBeVisible();
  expect(await body(page).innerHTML()).toBe(before);
}

test("PG-2: a paragraph can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Paragraph");
  await page.keyboard.type("First paragraph");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second paragraph");
  await expectSurvivesReload(page, (e) => e.locator("p", { hasText: "Second paragraph" }));
});

test("PG-2: headings 1, 2 and 3 can be created and are unchanged after a reload", async ({ page }) => {
  await newPage(page, "Headings");
  for (const level of [1, 2, 3]) {
    await page.keyboard.press(`Control+Alt+${level}`);
    await page.keyboard.type(`Heading ${level}`);
    await page.keyboard.press("Enter");
  }
  for (const level of [1, 2, 3]) await expect(body(page).locator(`h${level}`)).toHaveText(`Heading ${level}`);
  await expectSurvivesReload(page, (e) => e.locator("h3"));
  for (const level of [1, 2, 3]) await expect(body(page).locator(`h${level}`)).toHaveText(`Heading ${level}`);
});

test("PG-2: bold and italic text can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Marks");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("strong words");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" and ");
  await page.keyboard.press("Control+i");
  await page.keyboard.type("slanted words");
  await expect(body(page).locator("strong")).toHaveText("strong words");
  await expect(body(page).locator("em")).toHaveText("slanted words");
  await expectSurvivesReload(page, (e) => e.locator("em"));
});

test("PG-2: a clickable link can be created and is unchanged after a reload", async ({ page, context }) => {
  await context.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Example docs</title>" }));
  await newPage(page, "Link");
  await page.keyboard.type("See https://example.com/docs ");
  await page.keyboard.type("for more");
  const link = body(page).locator('a[href="https://example.com/docs"]');
  await expect(link).toHaveText("https://example.com/docs");
  await expectSurvivesReload(page, (e) => e.locator('a[href="https://example.com/docs"]'));
  const popup = page.waitForEvent("popup");
  await body(page).locator("a").click();
  expect((await popup).url()).toBe("https://example.com/docs");
});

test("PG-2: a bullet list can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Bullets");
  await page.keyboard.press("Control+Shift+8");
  await page.keyboard.type("one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect(body(page).locator("ul > li")).toHaveCount(2);
  await expectSurvivesReload(page, (e) => e.locator("ul > li"));
  await expect(body(page).locator("ul > li")).toHaveCount(2);
});

test("PG-2: a numbered list can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Numbers");
  await page.keyboard.press("Control+Shift+7");
  await page.keyboard.type("one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await expect(body(page).locator("ol > li")).toHaveCount(2);
  await expectSurvivesReload(page, (e) => e.locator("ol > li"));
  await expect(body(page).locator("ol > li")).toHaveCount(2);
});

test("PG-2: a task list can be created, checked, and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Tasks");
  await page.keyboard.press("Control+Shift+9");
  await page.keyboard.type("done thing");
  await page.keyboard.press("Enter");
  await page.keyboard.type("open thing");
  await expect(body(page).locator('ul[data-type="taskList"] > li')).toHaveCount(2);
  await body(page).getByRole("checkbox").first().check();
  await expect(body(page).locator('li[data-checked="true"]')).toHaveCount(1);
  await expectSurvivesReload(page, (e) => e.locator('li[data-checked="true"]'));
  await expect(body(page).getByRole("checkbox").first()).toBeChecked();
  await expect(body(page).getByRole("checkbox").last()).not.toBeChecked();
});

test("PG-2: a code block can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Code");
  await page.keyboard.press("Control+Alt+c");
  await page.keyboard.type("const x = 1;");
  await expect(body(page).locator("pre > code")).toHaveText("const x = 1;");
  await expectSurvivesReload(page, (e) => e.locator("pre > code"));
  await expect(body(page).locator("pre > code")).toHaveText("const x = 1;");
});

test("PG-2: a divider can be created and is unchanged after a reload", async ({ page }) => {
  await newPage(page, "Divider");
  await page.keyboard.type("above");
  await page.keyboard.press("Enter");
  await page.keyboard.type("---");
  await expect(body(page).locator("hr")).toHaveCount(1);
  await page.keyboard.type("below");
  await expectSurvivesReload(page, (e) => e.locator("hr"));
});

test("PG-2: pasted HTML with a script and a table shows only its text and allowed elements", async ({ page }) => {
  await newPage(page, "Paste");
  await body(page).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/html", `<h2>Pasted</h2><script>window.__pwned = 1</script><table><tr><td>Cell A</td><td>Cell B</td></tr></table><p><strong>bold</strong></p>`);
    data.setData("text/plain", "Pasted Cell A Cell B bold");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(body(page).locator("h2")).toHaveText("Pasted");
  await expect(body(page)).toContainText("Cell A");
  await expect(body(page)).toContainText("Cell B");
  await expect(body(page).locator("strong")).toHaveText("bold");
  await expect(body(page).locator("table, script, td")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

// PG-5 adds the image element.
test("PG-2: an image is unchanged after a reload", async ({ page }) => {
  await signIn(page);
  await createPage(page, `Image element ${Math.random().toString(36).slice(2, 8)}`);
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

test("PG-2: a task's checkbox is vertically centred on its first line of text", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Task align");
  await body(page).click();
  await page.keyboard.type("[] a task with some text");
  const item = body(page).locator('ul[data-type="taskList"] > li').first();
  const box = (await item.locator('input[type="checkbox"]').boundingBox())!;
  const text = await item.locator("p").first().evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getClientRects()[0]!;
    return { y: r.y, height: r.height };
  });
  expect(Math.abs(box.y + box.height / 2 - (text.y + text.height / 2))).toBeLessThanOrEqual(1);
});

/**
 * A backspace as Android keyboards send it: no Backspace key, only a `beforeinput` of type
 * `deleteContentBackward`. Unless the editor cancels it, the browser then edits the page itself;
 * `firefox` replays what Firefox does in an empty list item (it takes the paragraph out of the
 * item), otherwise nothing changes, as in Chrome when the keyboard aims at a checkbox's label.
 */
async function phoneBackspace(page: Page, { firefox }: { firefox: boolean }) {
  await body(page).evaluate((editor, firefox) => {
    const event = new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
    if (event.defaultPrevented || !firefox) return;
    const paragraph = getSelection()?.anchorNode?.parentElement?.closest("p") ?? (getSelection()?.anchorNode as Element | null)?.closest?.("p");
    if (!paragraph) throw new Error("no paragraph at the caret");
    const item = paragraph.parentElement!;
    paragraph.remove();
    item.append(document.createElement("br"));
    editor.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }));
  }, firefox);
}

const lists = [
  { name: "bullet", shortcut: "Control+Shift+8", items: "ul:not([data-type]) > li" },
  { name: "numbered", shortcut: "Control+Shift+7", items: "ol > li" },
  { name: "task", shortcut: "Control+Shift+9", items: 'ul[data-type="taskList"] > li' },
];

for (const firefox of [true, false]) {
  for (const list of lists) {
    test(`PG-2: a phone keyboard's backspace (${firefox ? "Firefox" : "Chrome"}) turns an empty ${list.name} item into a paragraph`, async ({ page }) => {
      await newPage(page, `Phone backspace ${list.name}`);
      await page.keyboard.press(list.shortcut);
      await page.keyboard.type("first item");
      await page.keyboard.press("Enter");
      await expect(body(page).locator(list.items)).toHaveCount(2);
      await phoneBackspace(page, { firefox });
      await expect(body(page).locator(list.items)).toHaveCount(1);
      await expect(body(page).locator(`${list.items} p`)).toHaveText("first item");
      await page.keyboard.type("after the list");
      await expect(body(page).locator("p", { hasText: "after the list" })).toHaveCount(1);
      await expect(body(page).locator(`${list.items} p`)).toHaveText("first item");
    });
  }
}
