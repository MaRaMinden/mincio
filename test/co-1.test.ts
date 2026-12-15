import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { uuidv7 } from "../src/shared/uuid.ts";
import { createCollab } from "../src/server/collab.ts";
import { setup } from "./helpers.ts";

function insertPage(db: ReturnType<typeof setup>["db"], id: string) {
  const now = new Date().toISOString();
  db.prepare("insert into pages (id, parent_id, kind, title, created_at, updated_at) values (?, null, 'page', '', ?, ?)").run(id, now, now);
}

/** Writes paragraphs into the document the way Tiptap's Collaboration extension stores them. */
function writeParagraphs(doc: Y.Doc, texts: string[]) {
  const fragment = doc.getXmlFragment("default");
  fragment.insert(
    fragment.length,
    texts.map((t) => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(t)]);
      return p;
    }),
  );
}

test("CO-1: a page body is stored in pages.doc and its text in pages.plain_text", async () => {
  const { db, auth, config } = setup();
  const id = uuidv7();
  insertPage(db, id);
  const { hocuspocus } = createCollab(db, auth, config);
  const connection = await hocuspocus.openDirectConnection(id);
  await connection.transact((doc) => writeParagraphs(doc, ["Hello", "world"]));
  await connection.disconnect();

  const row = db.prepare("select doc, plain_text from pages where id = ?").get(id) as { doc: Buffer | null; plain_text: string };
  assert.ok(row.doc && row.doc.length > 0, "the Yjs state is saved");
  assert.equal(row.plain_text, "Hello\nworld");
});

test("CO-1: a stored page body loads again in a new server instance", async () => {
  const { db, auth, config } = setup();
  const id = uuidv7();
  insertPage(db, id);
  const first = createCollab(db, auth, config).hocuspocus;
  const writer = await first.openDirectConnection(id);
  await writer.transact((doc) => writeParagraphs(doc, ["Still here"]));
  await writer.disconnect();

  const second = createCollab(db, auth, config).hocuspocus;
  const reader = await second.openDirectConnection(id);
  assert.equal(reader.document?.getXmlFragment("default").toArray().length, 1);
  assert.match(reader.document?.getXmlFragment("default").toString() ?? "", /Still here/);
  await reader.disconnect();
});

test("CO-1: a document name that is not an existing page is refused", async () => {
  const { db, auth, config } = setup();
  const { hocuspocus } = createCollab(db, auth, config);
  await assert.rejects(hocuspocus.openDirectConnection(uuidv7()));
  assert.equal((db.prepare("select count(*) as n from pages").get() as { n: number }).n, 0);
});
