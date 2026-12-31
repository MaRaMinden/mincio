import { expect, test, type Page } from "@playwright/test";
import { account, createPage, signIn } from "./helpers.ts";

// The createPage helper needs the desktop sidebar; the sign-in screen has no phone-specific layout.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "desktop", "desktop only");
});

const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 8)}`;

/** Ends the session on the server but leaves the browser's old cookie, as when a session expires. */
async function expireSession(page: Page) {
  const cookies = await page.context().cookies();
  const response = await page.request.post("/api/auth/sign-out", { data: {}, headers: { origin: new URL(page.url()).origin } });
  expect(response.ok()).toBe(true);
  await page.context().clearCookies();
  await page.context().addCookies(cookies);
}

async function signInAgain(page: Page) {
  const { email, password } = account();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("AC-1: after the session ends, opening a page shows sign-in, not \"Page not found\", and sign-in returns to that page", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Expiry open"));
  await expireSession(page);
  const target = `/p/${crypto.randomUUID()}`;
  await page.evaluate((path) => {
    history.pushState({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, target);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(target);
  await signInAgain(page);
  // The page does not exist, so after signing in the notice is right, at the same URL.
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(target);
});

test("AC-1: after the session ends, \"+ New page\" shows sign-in, and after signing in returns to the open page with a \"not saved\" notice", async ({ page }) => {
  await signIn(page);
  const title = unique("Expiry new");
  await createPage(page, title);
  const url = page.url();
  await expireSession(page);
  await page.getByRole("button", { name: "+ New page" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect.poll(() => page.url()).toBe(url);
  await signInAgain(page);
  await expect(page.getByLabel("Page title")).toHaveValue(title);
  await expect(page.getByRole("alert")).toContainText("You were signed out. The change was not saved.");
  await expect(page.getByRole("heading", { name: "Page not found" })).toHaveCount(0);
  expect(page.url()).toBe(url);
});

test("AC-1: after the session ends, the @-picker shows sign-in", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Expiry picker"));
  const url = page.url();
  await expect(page.getByRole("textbox", { name: "Page body" })).toBeVisible();
  await expireSession(page);
  await page.getByRole("textbox", { name: "Page body" }).click();
  await page.keyboard.type("@");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(page.url()).toBe(url);
  await signInAgain(page);
  await expect(page.getByRole("textbox", { name: "Page body" })).toBeVisible();
  expect(page.url()).toBe(url);
});

test("AC-1: when the page connection drops after the session ended, sign-in shows instead of the offline banner", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "socket control, desktop only");
  const open = new Set<{ close(): void }>();
  await page.routeWebSocket(/\/api\/collab/, (ws) => {
    const server = ws.connectToServer();
    open.add(ws);
    server.onClose(() => ws.close());
  });
  await signIn(page);
  await createPage(page, unique("Expiry collab"));
  const url = page.url();
  await expect(page.getByRole("textbox", { name: "Page body" })).toBeVisible();
  await page.getByRole("textbox", { name: "Page body" }).click();
  await page.keyboard.type("connected");
  await expireSession(page);
  for (const ws of open) ws.close();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Offline" })).toHaveCount(0);
  expect(page.url()).toBe(url);
});

test("AC-1: a page that does not exist still shows \"Page not found\" while signed in", async ({ page }) => {
  await signIn(page);
  await page.goto(`/p/${crypto.randomUUID()}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("AC-1: an open page shows sign-in within 15 s of the session ending, without a click", async ({ page }) => {
  await signIn(page);
  await createPage(page, unique("Expiry untouched"));
  await expect(page.getByRole("textbox", { name: "Page body" })).toBeVisible();
  await expireSession(page);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible({ timeout: 15_000 });
});
