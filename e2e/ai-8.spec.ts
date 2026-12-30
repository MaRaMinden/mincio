import { randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test("AI-8: while a person types in the first paragraph, replace_text on the last one shows within 1 s and the typing is kept", async ({ page, baseURL }) => {
  await signIn(page, "e2e-ai-write-account.json");
  const name = `Editor ${randomBytes(3).toString("hex")}`;
  // The key comes from the same endpoint the settings page uses (AI-6 tests that page).
  const created = await page.request.post("/api/auth/api-key/create", { headers: { origin: baseURL! }, data: { name, metadata: { write: true } } });
  const { key } = (await created.json()) as { key: string };
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseURL}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  const call = async (tool: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    const text = result.content.map((c) => c.text ?? "").join("");
    expect(result.isError ?? false, text).toBe(false);
    return text;
  };
  try {
    const answer = await call("create_page", { title: name, markdown: "Start.\n\n## Middle\n\n- one\n- two\n\nThe meeting is on Monday." });
    const id = answer.match(/\/p\/([0-9a-f-]{36})/)![1];
    await page.goto(`/p/${id}`);
    const editor = page.getByRole("textbox", { name: "Page body" });
    const paragraphs = editor.locator("> p");
    await expect(paragraphs.last()).toHaveText("The meeting is on Monday.");
    await paragraphs.first().click();
    await page.keyboard.press("End");

    const typed = " All of this was typed while the AI changed the last paragraph.";
    const typing = page.keyboard.type(typed, { delay: 25 });
    await expect(paragraphs.first()).toContainText("All of");
    await call("edit_page", { id, mode: "replace_text", find: "Monday", markdown: "**Tuesday**" });
    await expect(paragraphs.last()).toHaveText("The meeting is on Tuesday.", { timeout: 1000 });
    await expect(paragraphs.first(), "the person is still typing").not.toContainText("paragraph.", { timeout: 1 });
    await typing;

    await expect(paragraphs.first()).toHaveText(`Start.${typed}`);
    await expect(editor.getByRole("listitem")).toHaveText(["one", "two"]);
    await expect.poll(() => call("read_page", { id })).toContain(`Start.${typed}\n\n## Middle\n\n- one\n- two\n\nThe meeting is on **Tuesday**.`);
  } finally {
    await client.close();
  }
});
