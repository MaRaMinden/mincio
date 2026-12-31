import { expect, test, type Browser, type Page } from "@playwright/test";
import { createPage, pngFile, signIn } from "./helpers.ts";

// PG-8: drawings. Desktop runs everything; the phone project runs the test for drawing with a finger.
const desktopOnly = () => test.skip(test.info().project.name !== "desktop", "desktop only");

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;
const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });
const picture = (page: Page) => body(page).getByRole("img", { name: "Drawing" });
const editButton = (page: Page) => body(page).getByRole("button", { name: "Edit drawing" });
const editor = (page: Page) => page.getByRole("dialog", { name: "Edit drawing" });
const canvas = (page: Page) => editor(page).locator("canvas.interactive");
const press = (page: Page, name: "Done" | "Cancel") => editor(page).getByRole("button", { name, exact: true }).click();

/** Types the shortcut on the empty line the cursor is in, and waits for the drawing editor. */
async function insertDrawing(page: Page) {
  await page.keyboard.type("[draw] ");
  await expect(canvas(page)).toBeVisible({ timeout: 15_000 });
}

/** Picks a tool in the drawing editor's toolbar, as a click or tap on it does. */
const pick = (page: Page, tool: string) => editor(page).locator(`label:has([data-testid="toolbar-${tool}"])`).click();

/** Drags on the canvas between two points, given from its top left corner. */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + from[0], box.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + (from[0] + to[0]) / 2, box.y + (from[1] + to[1]) / 2);
  await page.mouse.move(box.x + to[0], box.y + to[1]);
  await page.mouse.up();
}

async function drawRectangle(page: Page, from: [number, number] = [450, 250], to: [number, number] = [650, 380]) {
  await pick(page, "rectangle");
  await drag(page, from, to);
}

/** How many pixels of the drawing editor's canvas are not background: 0 for an empty drawing. */
const ink = (page: Page) =>
  editor(page).locator("canvas.static").evaluate((el) => {
    const { width, height } = el as HTMLCanvasElement;
    const { data } = (el as HTMLCanvasElement).getContext("2d")!.getImageData(0, 0, width, height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]! > 0 && data[i]! + data[i + 1]! + data[i + 2]! < 600) count += 1;
    return count;
  });

/** The picture is loaded, and this is its URL. */
async function pictureUrl(page: Page, nth = 0): Promise<string> {
  await expect(picture(page).nth(nth)).toBeVisible();
  await expect.poll(() => picture(page).nth(nth).evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(20);
  const src = await picture(page).nth(nth).getAttribute("src");
  expect(src).toMatch(/^\/files\/[0-9a-f-]{36}$/);
  return src!;
}

/** The page body is saved about 2 s after the last change. */
const saved = (page: Page) => page.waitForTimeout(2500);

/** A new page with one saved drawing of a rectangle. */
async function pageWithDrawing(page: Page, title: string): Promise<string> {
  await createPage(page, title);
  await body(page).click();
  await insertDrawing(page);
  await drawRectangle(page);
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  return pictureUrl(page);
}

type Network = { cut(options?: { silently?: boolean }): Promise<void>; restore(): Promise<void> };

/**
 * A browser whose connection can be delayed and cut. `silently` leaves the server's end open, as a laptop that
 * goes to sleep does: the server and the others only notice when nothing comes any more.
 */
async function person(browser: Browser, account?: string, delay = 0): Promise<{ page: Page; network: Network }> {
  const page = await (await browser.newContext()).newPage();
  let isCut = false;
  let isSilent = false;
  const open = new Map<{ close(): Promise<void> }, { close(): Promise<void> }>();
  await page.routeWebSocket(/\/api\/collab/, (ws) => {
    if (isCut) return void ws.close();
    const server = ws.connectToServer();
    open.set(ws, server);
    ws.onMessage((message) => void setTimeout(() => !isCut && server.send(message), delay));
    server.onMessage((message) => void setTimeout(() => !isCut && ws.send(message), delay));
    ws.onClose(() => {
      open.delete(ws);
      if (!isSilent) void server.close();
    });
    server.onClose(() => void ws.close());
  });
  await signIn(page, account);
  return {
    page,
    network: {
      async cut({ silently = false } = {}) {
        isCut = true;
        isSilent = silently;
        await page.context().setOffline(true);
        for (const [ws, server] of open) {
          await ws.close();
          if (!silently) await server.close();
        }
        open.clear();
      },
      async restore() {
        isCut = isSilent = false;
        await page.context().setOffline(false);
      },
    },
  };
}

/** A (E2E Tester) makes a page with a drawing, B (Cursor Tester) has it open too. */
async function twoPeople(browser: Browser, title: string, delay = 0) {
  const [a, b] = [await person(browser), await person(browser, "e2e-coeditor-account.json", delay)];
  const src = await pageWithDrawing(a.page, title);
  await saved(a.page);
  await b.page.goto(a.page.url());
  await expect(picture(b.page)).toHaveAttribute("src", src);
  return { a: a.page, b: b.page, networkA: a.network, src };
}

const editedBy = (page: Page, name: string) => body(page).getByText(`Being edited by ${name}`);

test("PG-8: [draw] and a space opens the drawing editor; Done shows the picture, also after a reload; Cancel after moving the rectangle leaves the picture as it was", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  await createPage(page, unique("Drawing"));
  await body(page).click();
  await insertDrawing(page);
  expect(await ink(page)).toBe(0);
  await drawRectangle(page);
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  const src = await pictureUrl(page);
  await expect(body(page)).not.toContainText("[draw]");
  // As large as it was drawn: 200 wide, plus a margin.
  const { width } = (await picture(page).boundingBox())!;
  expect(width).toBeGreaterThan(195);
  expect(width).toBeLessThan(260);

  // What is typed next goes below the drawing, not in its place.
  await page.keyboard.type("Caption");
  await expect(body(page)).toContainText("Caption");
  await expect(picture(page)).toHaveCount(1);

  await saved(page);
  await page.reload();
  expect(await pictureUrl(page)).toBe(src);

  await picture(page).click();
  await expect(canvas(page)).toBeVisible();
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  // Select everything and move it.
  await canvas(page).click({ position: { x: 300, y: 550 } });
  await page.keyboard.press("Control+a");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await press(page, "Cancel");
  await expect(editor(page)).toHaveCount(0);
  await saved(page);
  await page.reload();
  expect(await pictureUrl(page)).toBe(src);
});

test("PG-8: [draw] only works on an empty line", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  await createPage(page, unique("Not a drawing"));
  await body(page).click();
  await page.keyboard.type("See [draw] here");
  await expect(body(page)).toContainText("See [draw] here");
  await page.keyboard.press("Enter");
  await page.keyboard.type("tail");
  await page.keyboard.press("Home");
  await page.keyboard.type("[draw] ");
  await expect(body(page)).toContainText("[draw] tail");
  await expect(editor(page)).toHaveCount(0);
  await expect(editButton(page)).toHaveCount(0);
});

test("PG-8: while A has a drawing open, B sees who edits it within 1 s and cannot open it; after Done B sees the new picture and can open it", async ({ browser }) => {
  desktopOnly();
  const { a, b, src } = await twoPeople(browser, unique("Lock"));
  await expect(editButton(b)).toBeEnabled();
  await editButton(a).click();
  await expect(editedBy(b, "E2E Tester")).toBeVisible({ timeout: 1000 });
  await expect(editButton(b)).toBeDisabled();
  await picture(b).click();
  await b.waitForTimeout(300);
  await expect(editor(b)).toHaveCount(0);
  // Their named cursors keep working next to it (CO-1).
  await body(b).press("End");

  await expect(canvas(a)).toBeVisible();
  await drawRectangle(a, [450, 450], [700, 520]);
  await press(a, "Done");
  await expect(picture(b)).not.toHaveAttribute("src", src);
  expect(await pictureUrl(b)).toBe(await pictureUrl(a));
  await expect(editedBy(b, "E2E Tester")).toHaveCount(0);
  await editButton(b).click();
  await expect(canvas(b)).toBeVisible();
  await expect(editedBy(a, "Cursor Tester")).toBeVisible();
  // Cancel frees it too.
  await press(b, "Cancel");
  await expect(editButton(a)).toBeEnabled();
});

test("PG-8: someone who opens the page while a drawing is being edited sees the note too, also in a second tab of the same user", async ({ browser }) => {
  desktopOnly();
  const a = await person(browser);
  await pageWithDrawing(a.page, unique("Late"));
  await saved(a.page);
  await editButton(a.page).click();
  await expect(editor(a.page)).toBeVisible();
  const late = await person(browser, "e2e-coeditor-account.json");
  await late.page.goto(a.page.url());
  await expect(editedBy(late.page, "E2E Tester")).toBeVisible();
  await expect(editButton(late.page)).toBeDisabled();
  const tab = await a.page.context().newPage();
  await tab.goto(a.page.url());
  await expect(editedBy(tab, "E2E Tester")).toBeVisible();
  await expect(editButton(tab)).toBeDisabled();
});

test("PG-8: when two people open a drawing at the same moment, one gets a notice and their drawing editor closes", async ({ browser }) => {
  desktopOnly();
  // B's connection takes 600 ms each way, so B opens the drawing before hearing of A.
  const { a, b, src } = await twoPeople(browser, unique("Tie"), 600);
  await editButton(a).click();
  await editButton(b).click();
  // Only a drawing that B had opened says this. It closes after about a second, too soon to look for it on a busy machine.
  await expect(b.getByRole("alert")).toContainText("E2E Tester is already editing this drawing");
  await expect(editor(b)).toHaveCount(0);
  await expect(editButton(b)).toBeDisabled();
  await expect(editor(a)).toBeVisible();
  await expect(canvas(a)).toBeVisible();
  await a.waitForTimeout(1500);
  await expect(editor(a)).toBeVisible();
  await press(a, "Cancel");
  await expect(editButton(b)).toBeEnabled();
  await expect(picture(b)).toHaveAttribute("src", src);
});

test("PG-8: the drawing editor makes no request to another origin and causes no Content Security Policy errors", async ({ page }) => {
  desktopOnly();
  const foreign: string[] = [];
  const violations: string[] = [];
  const fonts: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!["data:", "blob:"].includes(url.protocol) && url.origin !== new URL(page.url()).origin) foreign.push(request.url());
    if (url.pathname.startsWith("/excalidraw/fonts/")) fonts.push(url.pathname);
  });
  page.on("console", (message) => {
    if (/content security policy|refused to/i.test(message.text())) violations.push(message.text());
  });
  await signIn(page);
  foreign.length = 0; // the first page load has no origin to compare with
  await page.evaluate(() => {
    const w = window as unknown as { violations: string[] };
    w.violations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await createPage(page, unique("Shut out"));
  await body(page).click();
  await insertDrawing(page);
  await drawRectangle(page);
  // Text loads the hand-drawn font, here also one for Chinese.
  await pick(page, "text");
  await canvas(page).click({ position: { x: 500, y: 500 } });
  await page.keyboard.type("Warehouse 仓库");
  await page.keyboard.press("Escape");
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  await pictureUrl(page);
  expect(fonts.some((path) => path.includes("Excalifont"))).toBe(true);
  expect(fonts.some((path) => path.includes("Xiaolai"))).toBe(true);
  expect(foreign).toEqual([]);
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([]);
});

test("PG-8: the drawing editor has no image tool, library, embeds, share links or links to other sites, and drops pasted images", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  await createPage(page, unique("Plain tools"));
  await body(page).click();
  await insertDrawing(page);
  for (const tool of ["rectangle", "ellipse", "arrow", "line", "freedraw", "text"]) await expect(editor(page).locator(`label:has([data-testid="toolbar-${tool}"])`)).toBeVisible();
  await expect(editor(page).getByTestId("toolbar-image")).toHaveCount(0);
  await expect(editor(page).getByRole("button", { name: /library/i })).toHaveCount(0);
  await expect(editor(page).getByRole("button", { name: /more tools/i })).toHaveCount(0);
  await expect(editor(page).getByRole("checkbox", { name: /library/i })).toHaveCount(0);

  await editor(page).getByTestId("main-menu-trigger").click();
  await expect(editor(page).getByTestId("dropdown-menu")).toBeVisible();
  await expect(editor(page).getByTestId("dropdown-menu")).not.toContainText(/collaborat|github|discord|follow|export|open|save/i);
  await page.keyboard.press("Escape");

  // Nor links on a shape.
  await drawRectangle(page);
  await expect(editor(page).getByRole("button", { name: "Duplicate" })).toBeVisible();
  await expect(editor(page).getByRole("button", { name: /link/i })).toHaveCount(0);
  await page.keyboard.press("Delete");
  await expect.poll(() => ink(page)).toBe(0);

  // Nor frames, by their key; the letter still works in text.
  await page.keyboard.press("f");
  await expect(editor(page).locator('label:has([data-testid="toolbar-selection"]) input')).toBeChecked();
  await drag(page, [450, 250], [650, 380]);
  await page.keyboard.press("t");
  await canvas(page).click({ position: { x: 500, y: 450 } });
  await page.keyboard.type("off");
  await expect(editor(page).locator("textarea")).toHaveValue("off");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Delete");
  await expect.poll(() => ink(page)).toBe(0);

  // An image and a web address to embed.
  await canvas(page).click({ position: { x: 300, y: 550 } });
  const paste = (kind: "image" | "text", value: string) =>
    page.evaluate(
      ([kind, value]) => {
        const data = new DataTransfer();
        if (kind === "image") data.items.add(new File([Uint8Array.from(atob(value), (c) => c.charCodeAt(0))], "p.png", { type: "image/png" }));
        else data.setData("text/plain", value);
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      },
      [kind, value] as const,
    );
  await paste("image", pngFile("p.png", 40).base64);
  await page.waitForTimeout(500);
  expect(await ink(page)).toBe(0);
  await expect(editor(page).getByRole("alert")).toContainText("images");

  await paste("text", JSON.stringify({ type: "excalidraw/clipboard", elements: [{ type: "image", id: "i", x: 0, y: 0, width: 200, height: 200, fileId: "f", status: "saved" }, { type: "embeddable", id: "e", x: 0, y: 0, width: 300, height: 200, link: "https://www.youtube.com/watch?v=gkGMXY0wekg" }], files: {} }));
  await paste("text", "https://www.youtube.com/watch?v=gkGMXY0wekg");
  await page.waitForTimeout(500);
  await expect(page.locator("iframe")).toHaveCount(0);

  // The search box of the app does not open behind it.
  await page.keyboard.press("Control+k");
  await press(page, "Cancel");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("PG-8: undo brings back the drawing as it was before the last Done, and select and Delete removes it", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  const first = await pageWithDrawing(page, unique("Step back"));
  // The button works from the keyboard.
  await editButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(canvas(page)).toBeVisible();
  await drawRectangle(page, [450, 450], [700, 520]);
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  await expect(picture(page)).not.toHaveAttribute("src", first);

  await page.keyboard.press("Control+z");
  await expect(picture(page)).toHaveAttribute("src", first);

  // After Cancel the drawing is selected.
  await picture(page).click();
  await expect(canvas(page)).toBeVisible();
  await press(page, "Cancel");
  await expect(editor(page)).toHaveCount(0);
  await page.keyboard.press("Delete");
  await expect(picture(page)).toHaveCount(0);
  await expect(editButton(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(picture(page)).toHaveAttribute("src", first);
});

test("PG-8: Cancel on a new drawing leaves an empty one that can be opened again", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  await createPage(page, unique("Empty"));
  await body(page).click();
  await insertDrawing(page);
  await press(page, "Cancel");
  await expect(editor(page)).toHaveCount(0);
  await expect(picture(page)).toHaveCount(0);
  await editButton(page).click();
  await expect(canvas(page)).toBeVisible();
  await drawRectangle(page);
  await press(page, "Done");
  await pictureUrl(page);
});

test("PG-8: a copy of a drawing is a drawing of its own", async ({ page, context }) => {
  desktopOnly();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  const src = await pageWithDrawing(page, unique("Copy"));
  await body(page).locator("p").last().click(); // the picture would open
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+v");
  await expect(picture(page)).toHaveCount(2);
  await editButton(page).nth(1).click();
  await expect(canvas(page)).toBeVisible();
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  await drawRectangle(page, [450, 450], [700, 520]);
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  await expect(picture(page).nth(1)).not.toHaveAttribute("src", src);
  await expect(picture(page).nth(0)).toHaveAttribute("src", src);
});

test("PG-8: dragging a drawing moves it, and dragging with Ctrl copies it, also above one that someone is editing", async ({ browser }) => {
  desktopOnly();
  const { a, b, src } = await twoPeople(browser, unique("Drag"));
  /** The blocks of the body from top to bottom: a picture's URL or the text, without the names at the cursors. */
  const order = (page: Page) =>
    body(page).evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      for (const caret of copy.querySelectorAll(".collaboration-carets__caret")) caret.remove();
      return [...copy.children].map((block) => (block.matches("img") ? block : block.querySelector("img"))?.getAttribute("src") ?? block.textContent).filter(Boolean);
    });
  const dropAbove = async (text: string, key?: string) => {
    const [from, to] = [(await picture(b).last().boundingBox())!, (await body(b).getByText(text).boundingBox())!];
    await b.mouse.move(from.x + 40, from.y + 40);
    await b.mouse.down();
    if (key) await b.keyboard.down(key);
    await b.mouse.move(from.x + 50, from.y + 20, { steps: 3 });
    await b.mouse.move(to.x + 2, to.y + 2, { steps: 5 });
    await b.mouse.up();
    if (key) await b.keyboard.up(key);
  };
  await body(b).locator("p").last().click();
  await b.keyboard.type("Top");
  await b.keyboard.press("Enter");
  await b.keyboard.type("Middle");
  await body(b).getByText("Middle").click();
  await expect.poll(() => order(b)).toEqual([src, "Top", "Middle"]);
  await dropAbove("Middle");
  await expect.poll(() => order(b)).toEqual(["Top", src, "Middle"]);
  await expect(editButton(b)).toHaveCount(1); // still a drawing, not only its picture

  await editButton(a).click();
  await expect(canvas(a)).toBeVisible();
  await drawRectangle(a, [450, 450], [700, 520]);
  await dropAbove("Top", "Control");
  await expect.poll(() => order(b)).toEqual([src, "Top", src, "Middle"]);
  // The copy is the new one: the other is still the drawing A has open.
  await expect(editButton(b).nth(0)).toBeEnabled();
  await expect(editButton(b).nth(1)).toBeDisabled();
  await press(a, "Done");
  await expect(editor(a)).toHaveCount(0);
  const changed = await pictureUrl(a, 1);
  expect(changed).not.toBe(src);
  await expect.poll(() => order(b)).toEqual([src, "Top", changed, "Middle"]);
});

test("PG-8: Done on an unchanged drawing keeps its picture, so an undo of the last change brings back picture and drawing together", async ({ browser }) => {
  desktopOnly();
  const { a, b, src } = await twoPeople(browser, unique("No change"));
  const open = async (page: Page) => {
    await expect(editButton(page)).toBeEnabled();
    await editButton(page).click();
    await expect(canvas(page)).toBeVisible();
    await canvas(page).click({ position: { x: 900, y: 550 } });
  };
  const done = async (page: Page) => {
    await press(page, "Done");
    await expect(editor(page)).toHaveCount(0);
    return pictureUrl(page);
  };
  await open(b);
  await drawRectangle(b, [450, 450], [700, 520]);
  const changed = await done(b);
  expect(changed).not.toBe(src);
  // Excalidraw tidies up the shapes when it opens them, so they are the same only from the second time on.
  await open(b);
  const tidied = await done(b);

  await expect(picture(a)).toHaveAttribute("src", tidied);
  await open(a);
  expect(await done(a)).toBe(tidied);
  await body(b).press("Control+z");
  await expect(picture(b)).toHaveAttribute("src", changed);
});

test("PG-8: when the picture cannot be saved, the drawing editor stays open and says so", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  const src = await pageWithDrawing(page, unique("Failed upload"));
  await editButton(page).click();
  await expect(canvas(page)).toBeVisible();
  await drawRectangle(page, [450, 450], [700, 520]);
  await page.route("**/api/files/*", (route) => route.fulfill({ status: 500, json: { error: "Broken" } }));
  await press(page, "Done");
  await expect(editor(page).getByRole("alert")).toContainText("could not be saved");
  await expect(editor(page)).toBeVisible();
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  await page.unroute("**/api/files/*");
  await press(page, "Done");
  await expect(editor(page)).toHaveCount(0);
  await expect(picture(page)).not.toHaveAttribute("src", src);
});

test("PG-8: a drawing over 1 MB is not saved, and the drawing editor stays open and says so", async ({ page }) => {
  desktopOnly();
  await signIn(page);
  await createPage(page, unique("Too large"));
  await body(page).click();
  await insertDrawing(page);
  await canvas(page).click({ position: { x: 300, y: 550 } });
  await page.evaluate(() => {
    const data = new DataTransfer();
    const points = Array.from({ length: 60_000 }, (_, i) => [(i % 300) + 0.123456789, (i % 200) + 0.987654321]);
    data.setData("text/plain", JSON.stringify({ type: "excalidraw/clipboard", elements: [{ type: "freedraw", id: "f", x: 0, y: 0, width: 300, height: 200, points, pressures: [], simulatePressure: true }] }));
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => ink(page), { timeout: 15_000 }).toBeGreaterThan(100);
  await press(page, "Done");
  await expect(editor(page).getByRole("alert")).toContainText("1 MB");
  await expect(editor(page)).toBeVisible();
});

test("PG-8: drawings cannot be opened while offline", async ({ browser }) => {
  desktopOnly();
  const { page, network } = await person(browser);
  await pageWithDrawing(page, unique("Offline"));
  await network.cut();
  await expect(editButton(page)).toBeDisabled();
  await picture(page).click();
  await expect(page.getByRole("alert")).toContainText("offline");
  await expect(editor(page)).toHaveCount(0);
  await network.restore();
  await expect(editButton(page)).toBeEnabled({ timeout: 15_000 });
});

test("PG-8: Done while offline keeps the drawing open; if someone else changed the drawing meanwhile, Done adds a second one instead of overwriting theirs", async ({ browser }) => {
  desktopOnly();
  test.setTimeout(60_000);
  const { a, b, networkA, src } = await twoPeople(browser, unique("Lost connection"));
  await editButton(a).click();
  await expect(canvas(a)).toBeVisible();
  await drawRectangle(a, [450, 450], [700, 520]);
  await networkA.cut();
  await press(a, "Done");
  await expect(editor(a).getByRole("alert")).toContainText("offline");
  await expect(editor(a)).toBeVisible();

  // A is gone, so B may edit it.
  await expect(editButton(b)).toBeEnabled();
  await editButton(b).click();
  await expect(canvas(b)).toBeVisible();
  await drawRectangle(b, [300, 450], [400, 520]);
  // A comes back while B is still drawing: B keeps the drawing, and A is told.
  await networkA.restore();
  await expect(editor(a).getByRole("alert")).toContainText("Cursor Tester", { timeout: 15_000 });
  await expect(editor(b)).toBeVisible();
  await press(b, "Done");
  await expect(editor(b)).toHaveCount(0);
  await expect(picture(b)).not.toHaveAttribute("src", src);
  const theirs = await pictureUrl(b);

  await press(a, "Done");
  await expect(editor(a)).toHaveCount(0);
  await expect(a.getByRole("alert")).toContainText("below");
  for (const page of [a, b]) {
    await expect(picture(page)).toHaveCount(2);
    expect(await pictureUrl(page, 0)).toBe(theirs);
  }
  expect(await pictureUrl(a, 1)).toBe(await pictureUrl(b, 1));
});

test("PG-8: after a short disconnect nobody used, Done saves the drawing in its place", async ({ browser }) => {
  desktopOnly();
  const { page, network } = await person(browser);
  const src = await pageWithDrawing(page, unique("Blip"));
  await editButton(page).click();
  await expect(canvas(page)).toBeVisible();
  await drawRectangle(page, [450, 450], [700, 520]);
  await network.cut();
  await press(page, "Done");
  await expect(editor(page).getByRole("alert")).toContainText("offline");
  await network.restore();
  await expect(async () => {
    await press(page, "Done");
    await expect(editor(page)).toHaveCount(0, { timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  await expect(picture(page)).toHaveCount(1);
  await expect(picture(page)).not.toHaveAttribute("src", src);
});

test("PG-8: the lock of someone whose connection dies without a word ends after about 30 s", async ({ browser }) => {
  desktopOnly();
  test.setTimeout(90_000);
  const { a, b, networkA } = await twoPeople(browser, unique("Silent"));
  await editButton(a).click();
  await expect(editButton(b)).toBeDisabled();
  await networkA.cut({ silently: true });
  await b.waitForTimeout(5000);
  await expect(editButton(b)).toBeDisabled();
  await expect(editButton(b)).toBeEnabled({ timeout: 45_000 });
});

test("PG-8: if the drawing was deleted meanwhile, Done adds it at the end of the page and says so", async ({ browser }) => {
  desktopOnly();
  const { a, b } = await twoPeople(browser, unique("Removed"));
  await editButton(a).click();
  await expect(canvas(a)).toBeVisible();
  await drawRectangle(a, [450, 450], [700, 520]);
  await body(b).click();
  await b.keyboard.press("Control+a");
  await b.keyboard.type("Only text now");
  await expect(picture(b)).toHaveCount(0);
  await press(a, "Done");
  await expect(editor(a)).toHaveCount(0);
  await expect(a.getByRole("alert")).toContainText("deleted");
  await expect(body(a)).toContainText("Only text now");
  expect(await pictureUrl(b)).toBe(await pictureUrl(a));
});

test("PG-8: drawing with a finger on a phone works, and Done saves", async ({ page }) => {
  test.skip(test.info().project.name !== "phone", "phone only");
  await signIn(page);
  await page.getByRole("button", { name: "Pages" }).click();
  await page.getByRole("button", { name: "+ New page" }).click();
  await page.waitForURL(/\/p\//);
  await page.getByLabel("Page title").fill(unique("Finger"));
  await body(page).tap();
  await insertDrawing(page);
  const box = (await editor(page).boundingBox())!;
  expect([box.x, box.y, box.width]).toEqual([0, 0, page.viewportSize()!.width]);
  for (const name of ["Done", "Cancel"]) await expect(editor(page).getByRole("button", { name, exact: true })).toBeInViewport();

  await editor(page).locator('label:has([data-testid="toolbar-freedraw"])').tap();
  const area = (await canvas(page).boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  const at = (i: number) => [{ x: area.x + 80 + i * 10, y: area.y + 250 + Math.round(40 * Math.sin(i / 2)) }];
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  // At the pace of a finger: moves without time between them are a fling to the browser, which then swallows the next tap.
  for (let i = 1; i < 20; i++) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i) });
    await page.waitForTimeout(16);
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  await editor(page).getByRole("button", { name: "Done", exact: true }).tap();
  await expect(editor(page)).toHaveCount(0);
  const src = await pictureUrl(page);

  // A tap on the picture opens it again.
  await picture(page).tap();
  await expect(canvas(page)).toBeVisible();
  await expect.poll(() => ink(page)).toBeGreaterThan(100);
  await editor(page).getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(picture(page)).toHaveAttribute("src", src);
});
