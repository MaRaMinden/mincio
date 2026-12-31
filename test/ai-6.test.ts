import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as Y from "yjs";
import type { ChangeEvent } from "../src/server/events.ts";
import type { RowResponse } from "../src/shared/databases.ts";
import type { TreePage } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, oauthToken, running, tokenScopes, type Running } from "./helpers.ts";

const READ_TOOLS = ["query_database", "read_page", "search"];
// The write tools of AI-6, the four of AI-7 and, last, the one of AI-10.
const WRITE_TOOLS = ["create_page", "create_row", "edit_page", "move_page", "rename_page", "trash_page", "update_row", "add_property", "create_database", "rename_option", "rename_property", "create_rows"];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS].sort();

const fixture = readFileSync(new URL("./fixtures/pg-3-all-elements.md", import.meta.url), "utf8").trimEnd();

/** The id in the first `/p/<id>` link of a tool's answer. */
const linkedId = (text: string) => text.match(/\/p\/([0-9a-f-]{36})/)?.[1] ?? assert.fail(`no page link in: ${text}`);

/** The body of a read_page answer: between the front matter and the sub-pages. */
function body(markdown: string): string {
  const end = markdown.indexOf("\n---\n", 4);
  return markdown.slice(end + 5).split("\n\nSub-pages:")[0]!.trim();
}

/** A running server and an MCP client with a write key named "Helper". */
async function writer() {
  const s = await running();
  let mcp: Awaited<ReturnType<typeof mcpClient>>;
  try {
    const { key } = await createKey(s, "Helper", { write: true });
    mcp = await mcpClient(s, { bearer: key });
  } catch (error) {
    await s.close();
    throw error;
  }
  const done = async () => {
    await mcp.close();
    await s.close();
  };
  return { s, mcp, done };
}

// The marker is left out of a response when there is none; these read that as null.
const tree = async (s: Running) =>
  ((await (await s.get("/api/pages")).json()) as { pages: TreePage[] }).pages.map((p) => ({ ...p, aiEditedBy: p.aiEditedBy ?? null }));
const row = async (s: Running, id: string) => {
  const r = (await (await s.get(`/api/rows/${id}`)).json()) as RowResponse;
  return { ...r, aiEditedBy: r.aiEditedBy ?? null };
};

/** A CRM-like database seeded by the user in the app: Companies (Status, Revenue, Website, Contacts) and People. */
async function seedDatabase(s: Running) {
  const ids = { companies: uuidv7(), people: uuidv7(), status: uuidv7(), revenue: uuidv7(), website: uuidv7(), contacts: uuidv7(), pair: uuidv7(), acme: uuidv7(), ada: uuidv7(), bob: uuidv7() };
  const send = async (m: Parameters<Running["send"]>[0]) => assert.equal((await s.send(m)).status, 200, JSON.stringify(m));
  await send({ type: "database.create", id: ids.companies, parentId: null, title: "Companies" });
  await send({ type: "database.create", id: ids.people, parentId: null, title: "People" });
  await send({ type: "property.create", id: ids.status, databaseId: ids.companies, name: "Status", propertyType: "select" });
  await send({ type: "property.create", id: ids.revenue, databaseId: ids.companies, name: "Revenue", propertyType: "number" });
  await send({ type: "property.create", id: ids.website, databaseId: ids.companies, name: "Website", propertyType: "text" });
  await send({ type: "relation.create", id: ids.contacts, pairId: ids.pair, databaseId: ids.companies, targetDatabaseId: ids.people, name: "Contacts" });
  await send({ type: "row.create", id: ids.acme, databaseId: ids.companies, title: "Acme" });
  await send({ type: "cell.set", rowId: ids.acme, propertyId: ids.website, value: "acme.example" });
  await send({ type: "row.create", id: ids.ada, databaseId: ids.people, title: "Ada" });
  await send({ type: "row.create", id: ids.bob, databaseId: ids.people, title: "Bob" });
  return ids;
}

test("AI-6: an API key with write access lists the three read tools and the write tools", async () => {
  const { mcp, done } = await writer();
  try {
    assert.deepEqual(await mcp.tools(), ALL_TOOLS);
  } finally {
    await done();
  }
});

test("AI-6: an OAuth token with the write scope lists the three read tools and the write tools", async () => {
  const s = await running();
  try {
    const { accessToken } = await oauthToken(s, { scope: "openid offline_access write" });
    assert.ok(tokenScopes(accessToken).includes("write"));
    const mcp = await mcpClient(s, { bearer: accessToken });
    assert.deepEqual(await mcp.tools(), ALL_TOOLS);
    await mcp.close();
  } finally {
    await s.close();
  }
});

test("AI-6: a read-only key, a token without write and a session list only the three read tools, and a write tool fails", async () => {
  const s = await running();
  try {
    const { key } = await createKey(s, "Reader");
    // The app asked for write, but the user did not tick "Also allow changes".
    const { accessToken } = await oauthToken(s, { scope: "openid offline_access write", accept: "openid offline_access" });
    assert.ok(!tokenScopes(accessToken).includes("write"));
    for (const credential of [{ bearer: key }, { bearer: accessToken }, { cookie: s.cookie }]) {
      const mcp = await mcpClient(s, credential);
      assert.deepEqual(await mcp.tools(), READ_TOOLS);
      const result = await mcp.call("create_page", { title: "Sneaky" });
      assert.equal(result.isError, true);
      await mcp.close();
    }
    assert.equal((await tree(s)).some((p) => p.title === "Sneaky"), false);
  } finally {
    await s.close();
  }
});

test("AI-6: create_page puts a page with a Markdown body under its parent, and read_page returns that Markdown", async () => {
  const { s, mcp, done } = await writer();
  try {
    const parent = linkedId((await mcp.call("create_page", { title: "Handbook" })).text);
    const created = await mcp.call("create_page", { title: "All elements", parent_id: parent, markdown: fixture });
    assert.equal(created.isError, false, created.text);
    assert.match(created.text, /^Created \[All elements\]\(\/p\/[0-9a-f-]{36}\)\.$/);
    const id = linkedId(created.text);
    assert.equal((await tree(s)).find((p) => p.id === id)?.parentId, parent);
    assert.equal(body((await mcp.call("read_page", { id })).text), fixture);
  } finally {
    await done();
  }
});

test("AI-6: edit_page with append adds Markdown to the end of the body, and with replace swaps the body", async () => {
  const { mcp, done } = await writer();
  try {
    const id = linkedId((await mcp.call("create_page", { title: "Notes", markdown: "First paragraph." })).text);
    const appended = await mcp.call("edit_page", { id, markdown: "Second paragraph." });
    assert.equal(appended.text, `Updated [Notes](/p/${id}).`);
    assert.equal(body((await mcp.call("read_page", { id })).text), "First paragraph.\n\nSecond paragraph.");
    await mcp.call("edit_page", { id, markdown: "# Fresh start", mode: "replace" });
    assert.equal(body((await mcp.call("read_page", { id })).text), "# Fresh start");
  } finally {
    await done();
  }
});

test("AI-6: create_row and update_row set text, number, select and relation cells by property name", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    const created = await mcp.call("create_row", {
      database_id: ids.companies,
      title: "Globex",
      cells: { status: "Lead", Revenue: 1200.5, Website: "globex.example", Contacts: [ids.ada] },
      markdown: "Met at the fair.",
    });
    assert.equal(created.isError, false, created.text);
    const globex = linkedId(created.text);
    assert.equal(created.text, `Created [Globex](/p/${globex}) in [Companies](/p/${ids.companies}).`);
    let r = await row(s, globex);
    assert.deepEqual(r.cells, { [ids.status]: "Lead", [ids.revenue]: 1200.5, [ids.website]: "globex.example" });
    assert.deepEqual(r.links[ids.contacts]?.map((l) => l.id), [ids.ada]);
    // "Lead" was a new option, created as typing it in a cell does (DB-2).
    assert.ok(r.properties.find((p) => p.id === ids.status)?.options?.some((o) => o.name === "Lead"));
    assert.equal(body((await mcp.call("read_page", { id: globex })).text), "Met at the fair.");

    const updated = await mcp.call("update_row", { id: globex, cells: { Revenue: "99", Contacts: [ids.bob], Status: null } });
    assert.equal(updated.text, `Updated [Globex](/p/${globex}).`);
    r = await row(s, globex);
    assert.deepEqual(r.cells, { [ids.revenue]: 99, [ids.website]: "globex.example" });
    assert.deepEqual(r.links[ids.contacts]?.map((l) => l.id), [ids.bob]);
  } finally {
    await done();
  }
});

test("AI-6: update_row leaves the properties it does not name unchanged", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    await mcp.call("update_row", { id: ids.acme, cells: { Revenue: 5 } });
    const r = await row(s, ids.acme);
    assert.deepEqual(r.cells, { [ids.revenue]: 5, [ids.website]: "acme.example" });
    assert.equal(r.title, "Acme");
  } finally {
    await done();
  }
});

test("AI-6: an unknown property, a bad number and a row of another database return one-sentence errors", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    const oneSentence = (text: string) => assert.match(text, /^[^\n]+[.]$/, text);

    const unknown = await mcp.call("update_row", { id: ids.acme, cells: { Stauts: "Won" } });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.text, "Unknown property 'Stauts'. Properties: Name, Status, Revenue, Website, Contacts.");

    const number = await mcp.call("update_row", { id: ids.acme, cells: { Revenue: "abc" } });
    assert.equal(number.isError, true);
    oneSentence(number.text);
    assert.match(number.text, /Revenue/);

    // Acme is a company, not a person, so it cannot be a contact.
    const other = await mcp.call("update_row", { id: ids.acme, cells: { Contacts: [ids.acme] } });
    assert.equal(other.isError, true);
    oneSentence(other.text);
    assert.match(other.text, /People/);

    const notRow = await mcp.call("update_row", { id: ids.companies, cells: {} });
    assert.equal(notRow.isError, true);
    oneSentence(notRow.text);
    // Nothing changed.
    assert.deepEqual((await row(s, ids.acme)).cells, { [ids.website]: "acme.example" });
  } finally {
    await done();
  }
});

test("AI-6: rename_page, move_page and trash_page change the title, the place and the trash state", async () => {
  const { s, mcp, done } = await writer();
  try {
    const a = linkedId((await mcp.call("create_page", { title: "A" })).text);
    const b = linkedId((await mcp.call("create_page", { title: "B", parent_id: a })).text);
    const c = linkedId((await mcp.call("create_page", { title: "C" })).text);

    assert.equal((await mcp.call("rename_page", { id: c, title: "Archive" })).text, `Renamed to [Archive](/p/${c}).`);
    assert.equal((await mcp.call("move_page", { id: a, parent_id: c })).text, `Moved [A](/p/${a}) under [Archive](/p/${c}).`);
    let pages = await tree(s);
    assert.equal(pages.find((p) => p.id === c)?.title, "Archive");
    assert.equal(pages.find((p) => p.id === a)?.parentId, c);

    const under = await mcp.call("move_page", { id: a, parent_id: b });
    assert.equal(under.isError, true);
    assert.equal(under.text, "A page cannot be moved under itself or one of its sub-pages.");
    assert.equal((await mcp.call("move_page", { id: a, parent_id: null })).text, `Moved [A](/p/${a}) to the top level.`);

    assert.equal((await mcp.call("trash_page", { id: a })).text, `Moved [A](/p/${a}) to the trash; it can be restored there.`);
    pages = await tree(s);
    assert.equal(pages.some((p) => p.id === a || p.id === b), false, "A and its sub-page B are in the trash");
    assert.equal((await mcp.call("rename_page", { id: a, title: "Changed" })).isError, true, "pages in the trash cannot be changed");
  } finally {
    await done();
  }
});

test("AI-6: a page trashed by AI comes back with Restore, and no tool deletes permanently", async () => {
  const { s, mcp, done } = await writer();
  try {
    assert.equal((await mcp.tools()).some((name) => /purge|delete|remove/.test(name)), false);
    const id = linkedId((await mcp.call("create_page", { title: "Keep me", markdown: "Still here." })).text);
    await mcp.call("trash_page", { id });
    assert.ok(s.db.prepare("select 1 from pages where id = ? and deleted_at is not null").get(id), "the page is in the trash, not gone");
    assert.equal((await s.send({ type: "page.restore", id })).status, 200);
    assert.equal(body((await mcp.call("read_page", { id })).text), "Still here.");
  } finally {
    await done();
  }
});

test("AI-6: an AI write records the credential's user as created_by and sends the same change events as the app", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    const events: ChangeEvent[] = [];
    const unsubscribe = s.events.subscribe((e) => events.push(e));
    const page = linkedId((await mcp.call("create_page", { title: "Minutes" })).text);
    assert.deepEqual(events, [{ type: "tree" }]);
    events.length = 0;
    await mcp.call("update_row", { id: ids.acme, cells: { Revenue: 7 } });
    assert.deepEqual(events, [{ type: "database", id: ids.companies }]);
    unsubscribe();
    const createdBy = (id: string) => (s.db.prepare("select created_by from pages where id = ?").get(id) as { created_by: string }).created_by;
    assert.equal(createdBy(page), s.userId);
    const globex = linkedId((await mcp.call("create_row", { database_id: ids.companies, title: "Globex" })).text);
    assert.equal(createdBy(globex), s.userId);
  } finally {
    await done();
  }
});

test("AI-6: an AI write sets the AI marker with the key's name; a person's rename or cell edit clears it", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    const page = linkedId((await mcp.call("create_page", { title: "Draft" })).text);
    assert.equal((await tree(s)).find((p) => p.id === page)?.aiEditedBy, "Helper");
    assert.equal((await s.send({ type: "page.rename", id: page, title: "Final" })).status, 200);
    assert.equal((await tree(s)).find((p) => p.id === page)?.aiEditedBy, null);

    await mcp.call("update_row", { id: ids.acme, cells: { Revenue: 3 } });
    assert.equal((await row(s, ids.acme)).aiEditedBy, "Helper");
    assert.equal((await s.send({ type: "cell.set", rowId: ids.acme, propertyId: ids.revenue, value: "4" })).status, 200);
    assert.equal((await row(s, ids.acme)).aiEditedBy, null);
  } finally {
    await done();
  }
});

test("AI-6: a person's body edit clears the AI marker", async () => {
  const { s, mcp, done } = await writer();
  try {
    const page = linkedId((await mcp.call("create_page", { title: "Draft", markdown: "From the AI." })).text);
    assert.equal((await tree(s)).find((p) => p.id === page)?.aiEditedBy, "Helper");
    // A person's edit reaches the server through Hocuspocus without an AI context.
    const connection = await s.collab.hocuspocus.openDirectConnection(page);
    await connection.transact((doc) => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText("From a person.")]);
      doc.getXmlFragment("default").push([p]);
    });
    await connection.disconnect();
    assert.equal((await tree(s)).find((p) => p.id === page)?.aiEditedBy, null);
  } finally {
    await done();
  }
});

test("AI-6: an AI link marks both linked rows; a person's unlink, option rename, option delete or property delete clears the marker of every row whose cells it changed", async () => {
  const { s, mcp, done } = await writer();
  try {
    const ids = await seedDatabase(s);
    const marker = async (id: string) => (await row(s, id)).aiEditedBy;
    const send = async (m: Parameters<Running["send"]>[0]) => assert.equal((await s.send(m)).status, 200, JSON.stringify(m));

    // DB-3: a link changes the relation cells on both sides.
    await mcp.call("update_row", { id: ids.acme, cells: { Contacts: [ids.ada] } });
    assert.deepEqual([await marker(ids.acme), await marker(ids.ada)], ["Helper", "Helper"]);
    await send({ type: "relation.unlink", propertyId: ids.pair, rowId: ids.ada, targetRowId: ids.acme });
    assert.deepEqual([await marker(ids.acme), await marker(ids.ada)], [null, null], "unlinking clears both rows");

    await mcp.call("update_row", { id: ids.acme, cells: { Status: "Lead" } });
    assert.equal(await marker(ids.acme), "Helper");
    await send({ type: "select.renameOption", propertyId: ids.status, from: "Lead", to: "Prospect" });
    assert.equal(await marker(ids.acme), null, "renaming an option changes the cells that use it");

    await mcp.call("update_row", { id: ids.acme, cells: { Status: "Won" } });
    assert.equal(await marker(ids.acme), "Helper");
    await send({ type: "select.deleteOption", propertyId: ids.status, name: "Won" });
    assert.equal(await marker(ids.acme), null, "deleting an option empties the cells that use it");

    await mcp.call("update_row", { id: ids.acme, cells: { Website: "acme.ai" } });
    assert.equal(await marker(ids.acme), "Helper");
    await send({ type: "property.delete", id: ids.website });
    assert.equal(await marker(ids.acme), null, "deleting a property deletes its values");

    await mcp.call("update_row", { id: ids.acme, cells: { Contacts: [ids.bob] } });
    assert.deepEqual([await marker(ids.acme), await marker(ids.bob)], ["Helper", "Helper"]);
    await send({ type: "property.delete", id: ids.contacts });
    assert.deepEqual([await marker(ids.acme), await marker(ids.bob)], [null, null], "deleting a relation deletes the links on both sides");
  } finally {
    await done();
  }
});

test("AI-6: Markdown that cannot be converted is refused by create_page and edit_page, and no page is left behind", async () => {
  const { s, mcp, done } = await writer();
  try {
    const markdown = `${">".repeat(5000)} x`;
    const count = () => s.db.prepare("select count(*) from pages").pluck().get();
    const before = count();
    const created = await mcp.call("create_page", { title: "Deep", markdown });
    assert.equal(created.isError, true);
    assert.match(created.text, /^Its markdown cannot be converted[^\n]+\.$/);
    assert.equal(count(), before);

    const id = /\/p\/([0-9a-f-]+)\)/.exec((await mcp.call("create_page", { title: "Kept", markdown: "Kept text" })).text)![1]!;
    for (const edit of [{ mode: "append" }, { mode: "replace" }, { mode: "replace_text", find: "Kept text" }]) {
      const edited = await mcp.call("edit_page", { id, ...edit, markdown });
      assert.equal(edited.isError, true);
      assert.match(edited.text, /^Its markdown cannot be converted[^\n]+\.$/);
    }
    assert.match((await mcp.call("read_page", { id })).text, /Kept text/);
  } finally {
    await done();
  }
});
