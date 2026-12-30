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

// PG-2: writing on a new page (issue 91).
const PLACEHOLDER = "Write, or type @ to link a page";
const title = (page: Page) => page.getByLabel("Page title");
const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`;

/** The text the CSS draws into the body's first block, such as the placeholder of an empty body. */
const drawn = (page: Page) => body(page).locator(":scope > p").first().evaluate((p) => getComputedStyle(p, "::before").content);

/** A new page with the given title, opened but with nothing typed into its body. */
async function emptyPage(page: Page, name: string) {
  await signIn(page);
  await createPage(page, unique(name));
  await expect(body(page)).toBeVisible();
}

test("PG-2: Enter in the title moves the cursor to the start of the body, on pages and row pages; on a database it only leaves the title", async ({ page }) => {
  await emptyPage(page, "Enter");
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("world");
  await title(page).press("Enter");
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("Hello ");
  await expect(body(page)).toHaveText("Hello world");

  await page.getByRole("button", { name: "+ New database" }).click();
  await expect(title(page)).toHaveValue("");
  await title(page).fill(unique("Enter database"));
  await title(page).press("Enter");
  await expect(title(page)).not.toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");

  await page.getByRole("button", { name: "+ New row" }).first().click();
  await expect(title(page)).toHaveValue("");
  await title(page).fill("A row");
  await title(page).press("Enter");
  await expect(body(page)).toBeFocused();
  await page.keyboard.type("Row text");
  await expect(body(page)).toHaveText("Row text");
});

test("PG-2: Enter pressed before the editor has loaded still gets the cursor there, unless the user went elsewhere", async ({ page }) => {
  await signIn(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/Editor-.*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "+ New page" }).click();
  await title(page).fill(unique("Slow editor"));
  await title(page).press("Enter");
  await expect(title(page)).not.toBeFocused();
  await expect(body(page)).toHaveCount(0);
  release();
  await expect(body(page)).toBeFocused();

  // Gone elsewhere: back into the title before the editor is there.
  const context = await page.context().browser()!.newContext();
  const other = await context.newPage();
  await signIn(other);
  let releaseOther = () => {};
  const heldOther = new Promise<void>((resolve) => (releaseOther = resolve));
  await other.route(/\/assets\/Editor-.*\.js$/, async (route) => {
    await heldOther;
    await route.continue();
  });
  await other.getByRole("button", { name: "+ New page" }).click();
  await title(other).fill(unique("Gone elsewhere"));
  await title(other).press("Enter");
  await title(other).click();
  releaseOther();
  await expect(body(other)).toBeVisible();
  await other.waitForTimeout(500);
  await expect(title(other)).toBeFocused();
  await context.close();
});

test("PG-2: the body takes the cursor at once, so a search opened right after Enter or a click keeps it", async ({ page }) => {
  await signIn(page);
  await createPage(page, "Cursor at once");
  await expect(body(page)).toBeFocused();
  // Late frames, as on a busy computer: focus that waits for one would come back after the search has opened.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (run) => window.setTimeout(() => frame(run), 300);
  });
  const box = page.getByRole("dialog", { name: "Search" }).getByRole("combobox", { name: "Search" });
  const searchKeepsTheCursor = async () => {
    await expect(body(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(box).toBeFocused();
    await page.waitForTimeout(700); // longer than a late frame
    await expect(box).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  };

  await page.getByLabel("Page title").press("Enter");
  await searchKeepsTheCursor();

  await page.getByLabel("Page title").focus();
  const bounds = (await body(page).boundingBox())!;
  await page.mouse.click(bounds.x + 20, bounds.y + bounds.height + 60);
  await searchKeepsTheCursor();
});

test("PG-2: an empty body shows a placeholder that never becomes part of the page", async ({ page, browser }) => {
  await emptyPage(page, "Placeholder");
  await expect.poll(() => drawn(page)).toContain(PLACEHOLDER);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // Typed and removed again, the body is empty once more. Only then does it have a paragraph in the
  // shared document for another browser's cursor to be in.
  await body(page).click();
  await page.keyboard.type("x");
  await expect.poll(() => drawn(page)).toBe("none");
  await page.keyboard.press("Backspace");
  await expect.poll(() => drawn(page)).toContain(PLACEHOLDER);

  // A second browser, whose cursor in the empty body leaves the placeholder where it is.
  const context = await browser.newContext();
  const b = await context.newPage();
  await signIn(b, "e2e-coeditor-account.json");
  await b.goto(`/p/${id}`);
  await expect.poll(() => drawn(b)).toContain(PLACEHOLDER);
  await body(b).click();
  await expect(page.locator(".collaboration-carets__caret")).toHaveCount(1);
  expect(await drawn(page)).toContain(PLACEHOLDER);
  await expect(body(b)).not.toContainText(PLACEHOLDER);

  await page.keyboard.type("y");
  await expect(body(b)).toHaveText(/y/);
  await expect.poll(() => drawn(b)).toBe("none");
  await page.keyboard.press("Backspace");
  await expect.poll(() => drawn(b)).toContain(PLACEHOLDER);
  // Past the 2 s after which the body and its plain text are saved.
  await page.waitForTimeout(2500);
  expect(await (await page.request.get(`/api/pages/${id}.md`)).text()).not.toContain("type @ to link");
  await context.close();
});

test("PG-2: a click anywhere below the text puts the cursor at the end of the body", async ({ page }) => {
  await emptyPage(page, "Click below");
  await body(page).click();
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Last line");
  await title(page).click();
  const box = (await body(page).boundingBox())!;
  // Far under the editor, under its left edge: a click in the last line would land at its start.
  await page.mouse.click(box.x + 2, page.viewportSize()!.height - 10);
  await expect(body(page)).toBeFocused();
  await page.keyboard.type(" end");
  await expect(body(page).locator("p").last()).toHaveText("Last line end");
});
