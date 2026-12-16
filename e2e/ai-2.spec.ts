import { createHash, randomBytes } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { account, signIn } from "./helpers.ts";

const REDIRECT = "http://localhost:8123/callback";

async function openSettings(page: import("@playwright/test").Page) {
  // At phone width, Settings sits in the sidebar behind the Pages button (UI-1).
  const pages = page.getByRole("button", { name: "Pages" });
  if (await pages.isVisible()) await pages.click();
  await page.getByRole("link", { name: "Settings" }).click();
}

test("AI-2: a key is created in settings with a name, shown once, and revoked", async ({ page, request, baseURL }) => {
  await signIn(page, "e2e-ai-account.json");
  await openSettings(page);
  await page.getByRole("textbox", { name: "Key name" }).fill("Claude Code on my laptop");
  await page.getByRole("button", { name: "Create key" }).click();

  const shown = page.getByRole("region", { name: "New key" });
  const key = (await shown.getByRole("textbox", { name: "Your new key" }).inputValue()).trim();
  expect(key.length).toBeGreaterThan(20);
  await expect(shown.getByRole("button", { name: "Copy" })).toBeVisible();

  // The key works against /mcp until it is revoked. `request` has no cookies, so only the key counts.
  const call = () =>
    request.post(`${baseURL}/mcp`, {
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
  expect((await call()).status()).toBe(200);

  // Reloading hides the key for good; the list shows the name only.
  await page.reload();
  await expect(page.getByRole("heading", { name: "API keys" })).toBeVisible();
  await expect(page.getByRole("region", { name: "New key" })).toHaveCount(0);
  const keys = page.getByRole("list", { name: "API keys" });
  await expect(keys.getByText("Claude Code on my laptop")).toBeVisible();
  await expect(page.getByText(key)).toHaveCount(0);

  await keys.getByRole("button", { name: "Revoke" }).click();
  await expect(keys.getByText("Claude Code on my laptop")).toHaveCount(0);
  expect((await call()).status()).toBe(401);
});

/** Registers an app the way a chat app does (open registration), then starts its authorization request
 * while signed out: it lands on the sign-in page, then on the consent page. */
async function openConsent(page: Page, baseURL: string, clientName: string) {
  await page.route(`${REDIRECT}*`, (route) => route.fulfill({ body: "back in the app" }));
  const registration = await page.request.post(`${baseURL}/api/auth/oauth2/register`, {
    data: { client_name: clientName, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
  });
  const { client_id } = await registration.json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URLSearchParams({
    client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "openid offline_access",
    resource: `${baseURL}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "abc",
  });
  await page.goto(`/api/auth/oauth2/authorize?${authorize}`);
  const { email, password } = account("e2e-ai-account.json");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("AI-2: signing in from an app's authorization request shows the consent page, and Allow returns to the app with a code", async ({ page, baseURL }) => {
  await openConsent(page, baseURL!, "Le Test Chat");

  await expect(page.getByRole("heading", { name: "Le Test Chat" })).toBeVisible();
  await expect(page.getByText("read access")).toBeVisible();
  await expect(page.getByRole("button", { name: "Deny" })).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(/localhost:8123\/callback\?.*code=/);
  expect(new URL(page.url()).searchParams.get("state")).toBe("abc");

  // The approved app is listed under Connected apps and can be revoked.
  await page.goto("/");
  // Wait for the app to load, or the phone's Pages button is not there yet when openSettings looks for it.
  await page.getByRole("heading", { name: /^Welcome, / }).waitFor();
  await openSettings(page);
  const apps = page.getByRole("list", { name: "Connected apps" });
  await expect(apps.getByText("Le Test Chat")).toBeVisible();
  await apps.getByRole("button", { name: "Revoke" }).click();
  await expect(apps.getByText("Le Test Chat")).toHaveCount(0);
});

test("AI-2: the consent page shows the host the access is sent to, a warning, and that a self-registered app is unverified", async ({ page, baseURL }) => {
  // Anyone can register an app called "Claude"; only the host tells the user where the access goes.
  await openConsent(page, baseURL!, "Claude");
  await expect(page.getByRole("heading", { name: "Claude" })).toBeVisible();
  const target = page.getByText("Access will be sent to");
  await expect(target).toContainText("localhost:8123");
  await expect(target.getByRole("strong")).toHaveText("localhost:8123");
  await expect(page.getByText("Unverified app", { exact: false })).toBeVisible();
  await expect(page.getByText("Only allow this if you just started it from your AI app.")).toBeVisible();
});
