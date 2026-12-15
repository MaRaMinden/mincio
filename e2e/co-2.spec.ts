import { expect, test, type Page } from "@playwright/test";
import { createPage, signIn, twoBrowsersOnOnePage } from "./helpers.ts";

// Cutting the network needs the desktop project's Chromium and two browsers on one server.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "short disconnects, desktop only");
});

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;
const body = (page: Page) => page.getByRole("textbox", { name: "Page body" });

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
  await expect(a.getByRole("status").filter({ hasText: "Offline – changes will sync" })).toBeVisible();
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
  await expect(page.getByRole("status").filter({ hasText: "Offline – changes will sync" })).toBeVisible();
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
