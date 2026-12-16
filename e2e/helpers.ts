import { expect, type Browser, type Page } from "@playwright/test";
import { randomFillSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";

/** A test account that scripts/e2e-server.ts creates (the main one by default). */
export function account(file = "e2e-account.json"): { email: string; password: string } {
  return JSON.parse(readFileSync(join(import.meta.dirname, "..", "test-results", file), "utf8"));
}

export async function signIn(page: Page, file = "e2e-account.json") {
  const { email, password } = account(file);
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: /^Welcome, / }).waitFor();
}

/** PG-1: opens the ··· menu on a page's sidebar row (it shows on hover). */
export async function openPageMenu(page: Page, title: string) {
  const row = page
    .getByRole("navigation", { name: "Pages" })
    .locator(".tree-row")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: `Page actions for ${title}` }).click();
}

/** PG-1: creates a page with "+ New page" (or "New sub-page" on the open page) and gives it a title. */
export async function createPage(page: Page, title: string, { sub = false } = {}) {
  // Wait for the new page before typing, or a slow browser types into the previous page's title.
  const before = page.url();
  if (sub) {
    await openPageMenu(page, await page.getByLabel("Page title").inputValue());
    await page.getByRole("menuitem", { name: "New sub-page" }).click();
  } else {
    await page.getByRole("button", { name: "+ New page" }).click();
  }
  await page.waitForURL((url) => url.href !== before && url.pathname.startsWith("/p/"));
  const input = page.getByLabel("Page title");
  await expect(input).toHaveValue("");
  await input.fill(title);
  await input.press("Enter");
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true }).waitFor();
}

/** The titles of the top-level pages in the sidebar, in order. */
export function topLevelTitles(page: Page) {
  return page.locator('ul[aria-label="Page tree"] > li > .tree-row a').allTextContents();
}

/** An image file the tests paste or drop into a page. */
export type TestFile = { name: string; type: string; base64: string };

function crc32(bytes: Buffer): number {
  return zlib.crc32(bytes);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** PG-5: a valid PNG of random pixels, stored uncompressed, so its size is known: about `side` × `side` × 4 bytes. */
export function pngFile(name: string, side: number): TestFile {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const rowBytes = 1 + side * 4;
  const raw = Buffer.alloc(rowBytes * side);
  for (let y = 0; y < side; y++) randomFillSync(raw, y * rowBytes + 1, side * 4);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 0 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return { name, type: "image/png", base64: png.toString("base64") };
}

/** PG-5: a small valid JPEG (1×1 pixel). */
export function jpegFile(name: string): TestFile {
  const base64 =
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";
  return { name, type: "image/jpeg", base64 };
}

export function svgFile(name: string): TestFile {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>';
  return { name, type: "image/svg+xml", base64: Buffer.from(svg).toString("base64") };
}

/** PG-5: pastes the file into the page body, as if it had been copied from an image viewer. */
export async function pasteFile(page: Page, file: TestFile) {
  await page.getByRole("textbox", { name: "Page body" }).click();
  await page.evaluate(async (f) => {
    const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], f.name, { type: f.type }));
    const target = document.querySelector('[aria-label="Page body"]')!;
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, file);
}

/** PG-5: drops the file onto the page body. */
export async function dropFile(page: Page, file: TestFile) {
  // The editor is a lazily loaded chunk: wait until the body exists.
  await page.getByRole("textbox", { name: "Page body" }).waitFor();
  await page.evaluate(async (f) => {
    const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], f.name, { type: f.type }));
    const target = document.querySelector('[aria-label="Page body"]')!;
    const rect = target.getBoundingClientRect();
    const init = { dataTransfer: data, bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 10 };
    target.dispatchEvent(new DragEvent("dragenter", init));
    target.dispatchEvent(new DragEvent("dragover", init));
    target.dispatchEvent(new DragEvent("drop", init));
  }, file);
}

/** Browser A (E2E Tester) creates a page; browser B (Cursor Tester) opens it from the sidebar. */
export async function twoBrowsersOnOnePage(browser: Browser, title: string) {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b, "e2e-coeditor-account.json");
  await createPage(a, title);
  await b.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true }).click();
  await expect(b.getByLabel("Page title")).toHaveValue(title);
  return { a, b };
}

/** CO-3: two browsers (the main and the co-editor account) on one database's table, which `seed` builds through `a`. */
export async function twoBrowsersOnOneDatabase(
  browser: Browser,
  seed: (a: Page) => Promise<string>,
) {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await signIn(a);
  await signIn(b, "e2e-coeditor-account.json");
  const database = await seed(a);
  await a.goto(`/p/${database}`);
  await b.goto(`/p/${database}`);
  return { a, b, database };
}
