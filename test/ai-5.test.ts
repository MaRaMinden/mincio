import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { plainText } from "../src/server/collab.ts";
import { applyMutation } from "../src/server/pages.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import { createKey, oauthToken, running, type Running } from "./helpers.ts";

const schema = getSchema(elementExtensions);
const ID = (n: number) => `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const PROJECTS = ID(1);
const ROADMAP = ID(2);
const TRASHED = ID(3);
const LONG = ID(4);
const MISSING = ID(999);

function addPage(s: Running, id: string, parentId: string | null, title: string, body: string) {
  const userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  applyMutation(s.db, { type: "page.create", id, parentId, title }, userId);
  const ydoc = prosemirrorJSONToYDoc(schema, markdownToDoc(body), "default");
  s.db.prepare("update pages set doc = ?, plain_text = ? where id = ?").run(Buffer.from(Y.encodeStateAsUpdate(ydoc)), plainText(ydoc), id);
  s.db.prepare("update pages set created_at = ?, updated_at = ? where id = ?").run("2026-12-01T10:00:00.000Z", "2026-12-01T10:00:00.000Z", id);
}

let s: Running;
let key: string;
let client: Client;

before(async () => {
  s = await running();
  const userId = (s.db.prepare('select id from "user" limit 1').get() as { id: string }).id;
  addPage(s, PROJECTS, null, "Projects", `# Goals\n\nWe grow a **garden**. See [Roadmap](/p/${ROADMAP}).\n\n- seeds\n- tools\n\n- [ ] water the plants`);
  addPage(s, ROADMAP, PROJECTS, "Garden roadmap", "## Spring\n\nLaunch plan.");
  addPage(s, TRASHED, null, "Old", "Gone soon.");
  applyMutation(s.db, { type: "page.delete", id: TRASHED }, userId);
  addPage(s, LONG, null, "Handbook", Array.from({ length: 900 }, (_, i) => `Paragraph ${i + 1} of the handbook explains one small rule.`).join("\n\n"));
  key = (await createKey(s)).key;
  client = new Client({ name: "suction-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(s.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
});

after(async () => {
  await client.close();
  await s.close();
});

const get = (id: string, headers: Record<string, string>) => fetch(`${s.origin}/api/pages/${id}.md`, { headers });

async function readPage(id: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name: "read_page", arguments: { id, ...args } })) as { content: { text: string }[] };
  return result.content[0]!.text;
}

test("AI-5: the response is byte-identical to the complete read_page output of the same page", async () => {
  for (const id of [PROJECTS, ROADMAP]) {
    const response = await get(id, { authorization: `Bearer ${key}` });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), await readPage(id, { max_chars: 32000 }));
  }
});

test("AI-5: a page longer than read_page's limit comes back whole, without a cut-off line", async () => {
  const text = await (await get(LONG, { authorization: `Bearer ${key}` })).text();
  assert.ok(text.length > 32000, `expected more than 32000 characters, got ${text.length}`);
  assert.ok(text.includes("Paragraph 900 of the handbook"));
  assert.ok(!text.includes("Cut off here"));
  // The same text, read in slices through read_page.
  assert.ok((await readPage(LONG, { max_chars: 32000 })).includes("Cut off here"));
});

test("AI-5: the response is Markdown", async () => {
  const response = await get(PROJECTS, { authorization: `Bearer ${key}` });
  assert.match(response.headers.get("content-type") ?? "", /^text\/markdown/);
});

test("AI-5: it works with a session", async () => {
  const response = await get(PROJECTS, { cookie: s.cookie });
  assert.equal(response.status, 200);
  assert.ok((await response.text()).startsWith(`---\nid: ${PROJECTS}\n`));
});

test("AI-5: it works with an API key", async () => {
  const response = await get(ROADMAP, { authorization: `Bearer ${key}` });
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes("## Spring"));
});

test("AI-5: it returns 401 without credentials, or with a wrong key or an OAuth token", async () => {
  for (const headers of [{} as Record<string, string>, { authorization: "Bearer suction_nonsense" }, { authorization: `Bearer ${(await oauthToken(s)).accessToken}` }]) {
    const response = await get(PROJECTS, headers);
    assert.equal(response.status, 401);
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
  }
});

test("AI-5: an unknown page and a page in the trash answer 404", async () => {
  for (const id of [MISSING, TRASHED]) {
    const response = await get(id, { authorization: `Bearer ${key}` });
    assert.equal(response.status, 404);
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
  }
});

test("AI-5: an API key cannot reach any other /api route, nor change data", async () => {
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const paths = ["/api/pages", "/api/me", "/api/trash", "/api/titles", "/api/events", `/api/pages/${PROJECTS}`, `/files/${ID(5)}`];
  for (const path of paths) assert.equal((await fetch(`${s.origin}${path}`, { headers })).status, 401, `GET ${path}`);
  const mutation = { type: "page.create", id: ID(50), parentId: null, title: "Sneaky" };
  for (const [method, path, body] of [
    ["POST", "/api/mutations", JSON.stringify(mutation)],
    ["PUT", `/api/files/${ID(51)}`, "x"],
    ["POST", `/api/pages/${PROJECTS}.md`, "x"],
    ["PUT", `/api/pages/${PROJECTS}.md`, "x"],
    ["DELETE", `/api/pages/${PROJECTS}.md`, undefined],
  ] as const) {
    assert.equal((await fetch(`${s.origin}${path}`, { method, headers, body })).status, 401, `${method} ${path}`);
  }
  assert.equal((s.db.prepare("select count(*) as n from pages where id = ?").get(ID(50)) as { n: number }).n, 0);
});
