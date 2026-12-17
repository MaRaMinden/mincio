import { expect, test, type Page } from "@playwright/test";
import { createPage, signIn, twoBrowsersOnOnePage } from "./helpers.ts";

// Cutting the network needs the desktop project's Chromium and two browsers on one server.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "short disconnects, desktop only");
});

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;
const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });
/** A UUIDv7, as the app makes them (CO-4). */
const uuid = () => {
  const hex = Date.now().toString(16).padStart(12, "0") + "7" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + "8" + Math.random().toString(16).slice(2, 5).padEnd(3, "0") + Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};
// CO-2: page text syncs later; titles, the page tree and database edits need a connection.
const PAGE_BANNER = "Offline – page text will sync; other changes need a connection";
const TABLE_BANNER = "Offline – changes need a connection";

/**
 * Cuts and restores one browser's network. `setOffline` stops HTTP; the WebSocket
 * to /api/collab is proxied through a route so it can be closed on cue too.
 */
async function controllableNetwork(page: Page) {
  let cut = false;
  const open = new Set<{ close(): void }>();
  await page.routeWebSocket(/\/api\/collab/, (ws) => {
    if (cut) {
      ws.close();
      return;
    }
    const server = ws.connectToServer();
    open.add(ws);
    ws.onClose(() => open.delete(ws));
    server.onClose(() => ws.close());
  });
  return {
    async cut() {
      cut = true;
      await page.context().setOffline(true);
      for (const ws of open) ws.close();
    },
    async restore() {
      cut = false;
      await page.context().setOffline(false);
    },
  };
}

test("CO-2: with the network cut for 10 s, text typed in browser A reaches browser B after the network returns", async ({ browser }) => {
  const { a, b } = await twoBrowsersOnOnePage(browser, unique("Offline sync"));
  const network = await controllableNetwork(a);
  await body(a).click();
  await a.keyboard.type("Online. ");
  await expect(body(b)).toContainText("Online.");

  await network.cut();
  await expect(a.getByRole("status").filter({ hasText: PAGE_BANNER })).toBeVisible();
  await body(a).click();
  await a.keyboard.press("End");
  await a.keyboard.type("Typed while offline");
  await expect(body(a)).toContainText("Typed while offline");
  await a.waitForTimeout(10_000);
  await expect(body(b)).not.toContainText("Typed while offline");

  await network.restore();
  await expect(body(b)).toContainText("Typed while offline", { timeout: 15_000 });
  await expect(a.getByRole("status").filter({ hasText: "Offline" })).toHaveCount(0);
  await expect(body(a)).toContainText("Online. Typed while offline");
});

test("CO-2: renaming a page while offline shows an error and keeps the old value", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const network = await controllableNetwork(page);
  await signIn(page);
  const title = unique("Before offline");
  await createPage(page, title);

  await network.cut();
  await expect(page.getByRole("status").filter({ hasText: PAGE_BANNER })).toBeVisible();
  const input = page.getByLabel("Page title");
  await input.click();
  await input.press("End");
  await input.pressSequentially(" changed");
  await expect(page.getByRole("alert")).toContainText("You are offline. The change was not saved.");
  await expect(input).toHaveValue(title);
  await expect(page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: title, exact: true })).toBeVisible();

  await network.restore();
  await page.reload();
  await expect(page.getByLabel("Page title")).toHaveValue(title);
});

test("CO-2: editing a cell while offline shows an error and keeps the old value", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const network = await controllableNetwork(page);
  await signIn(page);
  const mutate = async (m: Record<string, unknown>) => expect((await page.request.post("/api/mutations", { data: m })).ok()).toBe(true);
  const [database, note, row] = [uuid(), uuid(), uuid()];
  await mutate({ type: "database.create", id: database, parentId: null, title: unique("Offline cells") });
  await mutate({ type: "property.create", id: note, databaseId: database, name: "Note", propertyType: "text" });
  await mutate({ type: "row.create", id: row, databaseId: database, title: "Ann" });
  await mutate({ type: "cell.set", rowId: row, propertyId: note, value: "before" });
  await page.goto(`/p/${database}`);
  const cell = page.getByRole("textbox", { name: "Note of Ann" });
  await expect(cell).toHaveValue("before");

  await network.cut();
  await expect(page.getByRole("status").filter({ hasText: TABLE_BANNER })).toBeVisible();
  await expect(page.getByText("will sync")).toHaveCount(0);
  await cell.fill("after");
  await cell.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "You are offline. The change was not saved." })).toBeVisible();
  await expect(cell).toHaveValue("before");

  await network.restore();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Note of Ann" })).toHaveValue("before");
});

test("CO-2: a row page shows the offline banner, since its body syncs later and its cells need a connection", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const network = await controllableNetwork(page);
  await signIn(page);
  const [database, row] = [uuid(), uuid()];
  for (const m of [
    { type: "database.create", id: database, parentId: null, title: unique("Offline rows") },
    { type: "row.create", id: row, databaseId: database, title: "Ann" },
  ]) {
    expect((await page.request.post("/api/mutations", { data: m })).ok()).toBe(true);
  }
  await page.goto(`/p/${row}`);
  await expect(page.getByLabel("Page title")).toHaveValue("Ann");

  await network.cut();
  await expect(page.getByRole("status").filter({ hasText: PAGE_BANNER })).toBeVisible();
  await network.restore();
  await expect(page.getByRole("status").filter({ hasText: "Offline" })).toHaveCount(0);
});
