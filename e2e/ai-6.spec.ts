import { createHash, randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, type Page, test } from "@playwright/test";
import { account, signIn } from "./helpers.ts";

const REDIRECT = "http://localhost:8123/callback";

async function openSettings(page: Page) {
  // At phone width, Settings sits in the sidebar behind the Pages button (UI-1).
  const pages = page.getByRole("button", { name: "Pages" });
  if (await pages.isVisible()) await pages.click();
  await page.getByRole("link", { name: "Settings" }).click();
}

/** Creates a key in settings and returns it; `write` ticks "Allow writing". `open` goes to Settings first. */
async function createKey(page: Page, name: string, write: boolean, { open = true } = {}) {
  if (open) await openSettings(page);
  await page.getByRole("textbox", { name: "Key name" }).fill(name);
  if (write) await page.getByRole("checkbox", { name: "Allow writing" }).check();
  await page.getByRole("button", { name: "Create key" }).click();
  return (await page.getByRole("region", { name: "New key" }).getByRole("textbox", { name: "Your new key" }).inputValue()).trim();
}

async function mcp(baseURL: string, key: string) {
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseURL}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    const text = result.content.map((c) => c.text ?? "").join("");
    expect(result.isError ?? false, text).toBe(false);
    return text;
  };
  return { call, close: () => client.close() };
}

test("AI-6: text added with edit_page shows within 1 s in a browser that has the page open, with the AI marker", async ({ page, baseURL }) => {
  await signIn(page, "e2e-ai-write-account.json");
  const name = `Helper ${randomBytes(3).toString("hex")}`;
  const key = await createKey(page, name, true);
  const ai = await mcp(baseURL!, key);
  try {
    const created = await ai.call("create_page", { title: `AI notes ${name}`, markdown: "Written by a person? No." });
    const id = created.match(/\/p\/([0-9a-f-]{36})/)![1];
    await page.goto(`/p/${id}`);
    const editor = page.getByRole("textbox", { name: "Page body" });
    await expect(editor).toContainText("Written by a person? No.");
    await expect(page.getByText(`Edited by AI (${name})`)).toBeVisible();

    await ai.call("edit_page", { id, markdown: "Appended by the helper." });
    await expect(editor).toContainText("Appended by the helper.", { timeout: 1000 });
  } finally {
    await ai.close();
  }
});

test("AI-6: a key created in settings with Allow writing is listed as can write", async ({ page }) => {
  await signIn(page, "e2e-ai-write-account.json");
  const suffix = randomBytes(3).toString("hex");
  await createKey(page, `Writer ${suffix}`, true);
  // Still on Settings: the form is empty again and "Allow writing" unticked.
  await expect(page.getByRole("checkbox", { name: "Allow writing" })).not.toBeChecked();
  await createKey(page, `Reader ${suffix}`, false, { open: false });
  const keys = page.getByRole("list", { name: "API keys" });
  await expect(keys.getByRole("listitem").filter({ hasText: `Writer ${suffix}` })).toContainText("can write");
  await expect(keys.getByRole("listitem").filter({ hasText: `Reader ${suffix}` })).not.toContainText("can write");
});

test("AI-6: the consent page of an app that asks for write shows an unticked Also allow changes box; Allow without it gives no write", async ({ page, baseURL }) => {
  await page.route(`${REDIRECT}*`, (route) => route.fulfill({ body: "back in the app" }));
  const registration = await page.request.post(`${baseURL}/api/auth/oauth2/register`, {
    data: { client_name: "Writing chat", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
  });
  const { client_id } = await registration.json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URLSearchParams({
    client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "openid offline_access write",
    resource: `${baseURL}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "w",
  });
  await page.goto(`/api/auth/oauth2/authorize?${authorize}`);
  const { email, password } = account("e2e-ai-write-account.json");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  const box = page.getByRole("checkbox", { name: "Also allow changes" });
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(/localhost:8123\/callback\?.*code=/);
  const code = new URL(page.url()).searchParams.get("code")!;

  const token = await page.request.post(`${baseURL}/api/auth/oauth2/token`, {
    // Better Auth refuses a form POST without an Origin header, as a browser would send it.
    headers: { origin: baseURL! },
    form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: `${baseURL}/mcp` },
  });
  expect(token.status()).toBe(200);
  const { access_token } = (await token.json()) as { access_token: string };
  const scopes = (JSON.parse(Buffer.from(access_token.split(".")[1]!, "base64url").toString()) as { scope: string }).scope.split(" ");
  expect(scopes).not.toContain("write");
});

test("AI-6: settings and the consent page say that a writing AI can change databases and columns and that overwritten text cannot be restored", async ({ page, baseURL }) => {
  // The app registers itself before anyone signs in, as AI apps do.
  const registration = await page.request.post(`${baseURL}/api/auth/oauth2/register`, {
    data: { client_name: "Writing chat", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] },
  });
  const { client_id } = await registration.json();
  await signIn(page, "e2e-ai-write-account.json");
  await openSettings(page);
  const settings = page.getByRole("region", { name: "API keys" });
  await expect(settings).toContainText(/databases/);
  await expect(settings).toContainText(/columns/);
  await expect(settings).toContainText(/overwrites or merges cannot be restored/);

  const authorize = new URLSearchParams({
    client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "openid offline_access write",
    resource: `${baseURL}/mcp`,
    code_challenge: createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url"),
    code_challenge_method: "S256",
    state: "t",
  });
  // Already signed in, so the consent page comes straight away.
  await page.goto(`/api/auth/oauth2/authorize?${authorize}`);
  await expect(page.getByRole("checkbox", { name: "Also allow changes" })).toBeVisible();
  const consent = page.locator("label").filter({ hasText: "Also allow changes" });
  await expect(consent).toContainText(/databases/);
  await expect(consent).toContainText(/columns/);
  await expect(consent).toContainText(/overwrites or merges cannot be restored/);
});
