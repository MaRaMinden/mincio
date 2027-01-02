import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc, prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { openDatabase, type DB } from "../src/server/db.ts";
import type { ChangeEvent } from "../src/server/events.ts";
import { migrate } from "../src/server/migrate.ts";
import { pageMarkdown } from "../src/server/read.ts";
import { elementExtensions } from "../src/shared/elements.ts";
import { markdownToDoc } from "../src/shared/markdown.ts";
import type { Mutation, TitleHit } from "../src/shared/pages.ts";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createKey, mcpClient, ROOT, running, signedIn as baseSignedIn, tempDir, until, type Running } from "./helpers.ts";

const schema = getSchema(elementExtensions);
const ORIGIN = "http://localhost:3000"; // PUBLIC_URL of the test instance

/** Helpers on an instance: creating pages and rows, writing bodies as an editor does, and asking for backlinks. */
function tools(s: Pick<Running, "send" | "get" | "collab" | "db">) {
  const send = async (m: Mutation) => assert.equal((await s.send(m)).status, 200, JSON.stringify(m));
  const page = async (title: string, parentId: string | null = null) => {
    const id = uuidv7();
    await send({ type: "page.create", id, parentId, title });
    return id;
  };
  const database = async (title: string) => {
    const id = uuidv7();
    await send({ type: "database.create", id, parentId: null, title });
    return id;
  };
  const row = async (databaseId: string, title: string) => {
    const id = uuidv7();
    await send({ type: "row.create", id, databaseId, title });
    return id;
  };
  /** Replaces a page body, given as Markdown, and waits until it is saved. */
  const write = async (id: string, markdown: string) => {
    const connection = await s.collab.hocuspocus.openDirectConnection(id);
    await connection.transact((doc) => prosemirrorJSONToYXmlFragment(schema, markdownToDoc(markdown), doc.getXmlFragment("default")));
    await connection.disconnect();
  };
  const backlinks = async (id: string) => {
    const response = await s.get(`/api/pages/${id}/backlinks`);
    assert.equal(response.status, 200);
    return (await response.json()) as TitleHit[];
  };
  const titles = async (id: string) => (await backlinks(id)).map((b) => b.title);
  /** Sets when a page was last changed, so the order does not depend on how fast the test runs. */
  const changedAt = (id: string, time: string) => s.db.prepare("update pages set updated_at = ? where id = ?").run(time, id);
  return { send, page, database, row, write, backlinks, titles, changedAt };
}

async function signedIn() {
  const s = await baseSignedIn("pg7@example.org", "Pat");
  return { ...s, ...tools(s) };
}

test("PG-7: a page whose body gets an @-link to page B appears in B's backlinks once its body is saved, and removing the link removes it", async () => {
  const { page, write, backlinks } = await signedIn();
  const b = await page("Page B");
  const a = await page("Page A");
  assert.deepEqual(await backlinks(b), []);
  await write(a, `See [Page B](/p/${b}) for more.`);
  assert.deepEqual(await backlinks(b), [{ id: a, kind: "page", title: "Page A", parentTitle: null }]);
  await write(a, "See nothing.");
  assert.deepEqual(await backlinks(b), []);
});

test("PG-7: two links from the same page count once, and a link to itself is ignored", async () => {
  const { page, write, titles } = await signedIn();
  const b = await page("Page B");
  const a = await page("Page A");
  await write(a, `[one](/p/${b}) and [two](/p/${b})\n\n[again](/p/${b}), and [myself](/p/${a})`);
  assert.deepEqual(await titles(b), ["Page A"]);
  assert.deepEqual(await titles(a), []);
});

test("PG-7: links in headings, lists and tasks and full mincio URLs count; links to other sites do not", async () => {
  const { page, write, titles } = await signedIn();
  const b = await page("Page B");
  const bodies: [string, string, boolean][] = [
    ["heading", `## About [B](/p/${b})`, true],
    ["bold", `Read **[B](/p/${b})** now`, true],
    ["list", `- first\n- nested\n  - [B](/p/${b})`, true],
    ["task", `- [ ] ask [B](/p/${b})`, true],
    ["full URL", `[B](${ORIGIN}/p/${b})`, true],
    ["URL of a view", `[B](${ORIGIN}/p/${b}?view=1)`, true],
    ["other site", `[B](https://example.org/p/${b})`, false],
    ["deeper path", `[B](/p/${b}/more)`, false],
    ["plain text", `/p/${b}`, false],
  ];
  for (const [title, markdown] of bodies) await write(await page(title), markdown);
  assert.deepEqual((await titles(b)).sort(), bodies.filter((x) => x[2]).map((x) => x[0]).sort());
});

test("PG-7: the list names each page's parent, rows included, newest change first", async () => {
  const { page, database, row, write, backlinks, changedAt } = await signedIn();
  const companies = await database("Companies");
  const target = await row(companies, "Acme");
  const team = await page("Team");
  const minutes = await page("Minutes", team);
  const contact = await row(await database("People"), "Jane");
  for (const id of [minutes, contact]) await write(id, `[Acme](/p/${target}) of [Companies](/p/${companies})`);
  changedAt(minutes, "2026-12-01T10:00:00.000Z");
  changedAt(contact, "2026-12-02T10:00:00.000Z");
  const expected = [
    { id: contact, kind: "row", title: "Jane", parentTitle: "People" },
    { id: minutes, kind: "page", title: "Minutes", parentTitle: "Team" },
  ];
  assert.deepEqual(await backlinks(target), expected, "of a row");
  assert.deepEqual(await backlinks(companies), expected, "of a database");
  changedAt(minutes, "2026-12-03T10:00:00.000Z");
  assert.deepEqual(await backlinks(target), expected.toReversed());
});

test("PG-7: trashing the linking page removes it from the backlinks, and restoring it brings it back", async () => {
  const { page, write, titles, send } = await signedIn();
  const b = await page("Page B");
  const parent = await page("Parent");
  const a = await page("Page A", parent);
  await write(a, `[B](/p/${b})`);
  // Trashed with its parent, as well as on its own.
  for (const id of [a, parent]) {
    await send({ type: "page.delete", id });
    assert.deepEqual(await titles(b), []);
    await send({ type: "page.restore", id });
    assert.deepEqual(await titles(b), ["Page A"]);
  }
});

test("PG-7: a permanently deleted linking page never comes back, and permanent deletion leaves no link records", async () => {
  const { page, write, titles, send, collab, db } = await signedIn();
  const b = await page("Page B");
  const a = await page("Page A");
  await write(a, `[B](/p/${b})`);
  const open = await collab.hocuspocus.openDirectConnection(a);
  await send({ type: "page.delete", id: a });
  await send({ type: "page.purge", id: a });
  assert.deepEqual(await titles(b), []);
  // A create sent again, and a save from an editor that still had the page open.
  await send({ type: "page.create", id: a, parentId: null, title: "Page A" });
  await open.transact((doc) => prosemirrorJSONToYXmlFragment(schema, markdownToDoc(`Again [B](/p/${b})`), doc.getXmlFragment("default")));
  await open.disconnect();
  assert.deepEqual(await titles(b), []);
  const records = () => db.prepare("select * from page_links").all();
  assert.deepEqual(records(), []);

  // The same for the page that is linked to, also when the linking page is saved again.
  const c = await page("Page C");
  await write(c, `[B](/p/${b})`);
  assert.equal(records().length, 1);
  await send({ type: "page.delete", id: b });
  await send({ type: "page.purge", id: b });
  assert.deepEqual(records(), []);
  await write(c, `Still [B](/p/${b})`);
  assert.deepEqual(records(), []);
});

test("PG-7: a save that changes a page's links tells open browsers, and other saves do not", async () => {
  const { page, database, row, write, events } = await signedIn();
  const b = await page("Page B");
  const a = await page("Page A");
  const r = await row(await database("People"), "Jane");
  const sent: ChangeEvent[] = [];
  events.subscribe((e) => sent.push(e));
  // A row's links are not table data, so its database does not reload.
  for (const id of [a, r]) {
    for (const markdown of [`[B](/p/${b})`, "No link."]) {
      sent.length = 0;
      await write(id, markdown);
      await until("the event", () => sent.length > 0);
      assert.deepEqual(sent, [{ type: "tree" }]);
    }
  }
  await write(a, `[B](/p/${b})`);
  await until("the event", () => sent.length > 1);
  sent.length = 0;
  await write(a, `More text, the same link: [B](/p/${b}) and [B](/p/${b})`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(sent, []);
});

test("PG-7: read_page lists the linking pages under \"Linked from:\", after the sub-pages; a page without backlinks has no such list", async () => {
  const s = await running("pg7-mcp@example.org");
  const { page, write, database, row, changedAt } = tools(s);
  const { key } = await createKey(s);
  const client = await mcpClient(s, { bearer: key });
  try {
    const b = await page("Page B");
    const child = await page("Child", b);
    const a = await page("Page [A]");
    const jane = await row(await database("People"), "");
    await write(b, "The body.");
    await write(a, `[B](/p/${b})`);
    await write(jane, `[B](/p/${b})`);
    changedAt(a, "2026-12-01T10:00:00.000Z");
    changedAt(jane, "2026-12-02T10:00:00.000Z");
    const { text } = await client.call("read_page", { id: b });
    const list = `Linked from:\n\n- [Untitled](/p/${jane})\n- [Page \\[A\\]](/p/${a})`;
    assert.ok(text.endsWith(`\n---\n\nThe body.\n\nSub-pages:\n\n- [Child](/p/${child})\n\n${list}`), text);
    assert.doesNotMatch((await client.call("read_page", { id: a })).text, /Linked from:/);

    // It counts towards max_chars, and AI-5 returns it too.
    const cut = (await client.call("read_page", { id: b, max_chars: text.length - 1 })).text;
    assert.ok(cut.length < text.length);
    assert.match(cut, /\(Cut off here; call read_page with offset \d+ to read on\.\)$/);
    const bearer = { authorization: `Bearer ${key}` };
    assert.equal(await (await fetch(`${s.origin}/api/pages/${b}.md`, { headers: bearer })).text(), text);
    // The app's own list needs a session (AC-3).
    assert.equal((await fetch(`${s.origin}/api/pages/${b}/backlinks`, { headers: { cookie: s.cookie } })).status, 200);
    assert.equal((await fetch(`${s.origin}/api/pages/${b}/backlinks`, { headers: bearer })).status, 401);
  } finally {
    await client.close();
    await s.close();
  }
});

/** Starts the real server on a data folder, waits until it listens and stops it again. Returns what it printed. */
async function startAndStop(dataDir: string): Promise<string> {
  const server = spawn(process.execPath, [join(ROOT, "src/server/main.ts")], { env: { ...process.env, DATA_DIR: dataDir, BACKUP_DIR: tempDir("backups"), PORT: "0", PUBLIC_URL: ORIGIN } });
  let output = "";
  const ended = new Promise<void>((resolve) => server.on("close", () => resolve()));
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk;
      if (output.includes("mincio listening on")) resolve();
    };
    server.stdout.on("data", read);
    server.stderr.on("data", read);
    void ended.then(() => reject(new Error(`the server stopped: ${output}`)));
  });
  server.kill("SIGTERM");
  await ended;
  return output;
}

test("PG-7: bodies saved without their links (before the update, or by an older version since) get them when the server starts, and an unreadable body does not stop it", async () => {
  const dataDir = tempDir("data");
  const use = <T>(run: (db: DB) => T): T => {
    const db = openDatabase(dataDir);
    try {
      return run(db);
    } finally {
      db.close();
    }
  };
  const [a, b, c, trashed, broken] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
  const linkTo = (id: string) => Buffer.from(Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, markdownToDoc(`[link](/p/${id})`), "default")));
  // The data as the version before this one left it.
  const old = tempDir("mig");
  for (const file of readdirSync(join(ROOT, "migrations"))) if (file < "0011") copyFileSync(join(ROOT, "migrations", file), join(old, file));
  use((db) => {
    migrate(db, old);
    const insert = db.prepare("insert into pages (id, kind, title, doc, deleted_at, created_at, updated_at) values (?, 'page', ?, ?, ?, 'now', ?)");
    insert.run(broken, "Broken", Buffer.from([1, 2, 3, 250, 251]), null, "2026-12-01T10:00:00.000Z");
    insert.run(a, "Page A", linkTo(b), null, "2026-12-01T10:00:00.000Z");
    insert.run(b, "Page B", null, null, "2026-12-01T10:00:00.000Z");
    insert.run(c, "Page C", null, null, "2026-12-01T10:00:00.000Z");
    insert.run(trashed, "Trashed", linkTo(b), "2026-12-02T10:00:00.000Z", "2026-12-01T10:00:00.000Z");
  });
  const linkedFrom = (id: string) => use((db) => pageMarkdown(db, id).split("Linked from:\n\n")[1] ?? "");

  const output = await startAndStop(dataDir);
  assert.equal(linkedFrom(b), `- [Page A](/p/${a})`);
  assert.ok(output.includes(broken), "the log names the page that could not be read");
  use((db) => db.prepare("update pages set deleted_at = null where id = ?").run(trashed));
  assert.equal(linkedFrom(b).split("\n").length, 2, "a page in the trash is indexed too, so a restore brings it back");

  // An older version (a rollback) saves a body without its links: noticed by the time of the change.
  const save = (id: string, doc: Buffer, time: string) => use((db) => db.prepare("update pages set doc = ?, updated_at = ? where id = ?").run(doc, time, id));
  save(a, linkTo(c), "2026-12-03T10:00:00.000Z");
  // A body whose page has the same time is not read again, so a start with nothing changed stays cheap.
  save(trashed, linkTo(c), "2026-12-01T10:00:00.000Z");
  await startAndStop(dataDir);
  assert.equal(linkedFrom(b), `- [Trashed](/p/${trashed})`);
  assert.equal(linkedFrom(c), `- [Page A](/p/${a})`);
});
