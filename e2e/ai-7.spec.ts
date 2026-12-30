import { randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test("AI-7: add_property shows the new column and \"Edited by AI\" within 1 s in a browser that has the database open", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "desktop", "database table, desktop only");
  await signIn(page, "e2e-ai-write-account.json");
  const name = `Builder ${randomBytes(3).toString("hex")}`;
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
    const answer = await call("create_database", { title: `Funding ${name}`, properties: [{ name: "Funder", type: "text" }] });
    const id = answer.match(/\/p\/([0-9a-f-]{36})/)![1]!;
    // A person's column takes the marker away, so that add_property has to bring it back.
    const hex = Date.now().toString(16).padStart(12, "0") + "7" + randomBytes(2).toString("hex").slice(0, 3) + "8" + randomBytes(8).toString("hex").slice(0, 15);
    const property = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    await page.goto(`/p/${id}`);
    const table = page.getByRole("table", { name: "Rows" });
    await expect(table.getByRole("button", { name: "Funder", exact: true })).toBeVisible();
    await expect(page.getByText(`Edited by AI (${name})`)).toBeVisible();
    const added = await page.request.post("/api/mutations", { data: { type: "property.create", id: property, databaseId: id, name: "Contact", propertyType: "text" } });
    expect(added.ok()).toBe(true);
    await expect(page.getByText(`Edited by AI (${name})`)).toBeHidden();

    await call("add_property", { database_id: id, name: "Amount", type: "number" });
    await expect(table.getByRole("button", { name: "Amount", exact: true })).toBeVisible({ timeout: 1000 });
    await expect(page.getByText(`Edited by AI (${name})`)).toBeVisible({ timeout: 1000 });
  } finally {
    await client.close();
  }
});
