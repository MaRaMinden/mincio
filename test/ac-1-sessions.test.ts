import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { serve } from "@hono/node-server";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import * as Y from "yjs";
import { uuidv7 } from "../src/shared/uuid.ts";
import { removeUser, resetPassword } from "../src/server/users.ts";
import { sessionCookie, signedIn, signIn } from "./helpers.ts";

const until = async (what: string, done: () => boolean) => {
  for (const end = Date.now() + 5000; !done(); await new Promise((r) => setTimeout(r, 10))) assert.ok(Date.now() < end, `timed out: ${what}`);
};

const type = (doc: Y.Doc, text: string) => {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment("default").push([p]);
};

/** An instance with one page, listening on a free port; `open` opens the page's editor connection as a browser with `cookie` does. */
async function live(email: string) {
  const s = await signedIn(email, "Lena");
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: s.app.fetch, port: 0 }, () => resolve(started));
  });
  server.on("upgrade", s.collab.upgrade);
  const id = uuidv7();
  assert.equal((await s.send({ type: "page.create", id, parentId: null, title: "Open" })).status, 200);
  const sockets: HocuspocusProviderWebsocket[] = [];
  const open = async (cookie: string) => {
    class WithCookie extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { cookie, origin: "http://localhost:3000" } } as unknown as string[]);
      }
    }
    const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://localhost:${(server.address() as AddressInfo).port}/api/collab`, WebSocketPolyfill: WithCookie });
    sockets.push(websocketProvider);
    const document = new Y.Doc();
    const provider = new HocuspocusProvider({ websocketProvider, name: id, document });
    provider.attach();
    await until("the page opens", () => provider.synced);
    const state = { closed: false };
    websocketProvider.on("close", () => (state.closed = true));
    return { document, state };
  };
  /** The page body as the server holds it now. */
  const body = () => s.collab.hocuspocus.documents.get(id)?.getXmlFragment("default").toString() ?? "";
  const close = () => {
    for (const socket of sockets) socket.destroy();
    (server as unknown as { closeAllConnections(): void }).closeAllConnections();
    server.close();
  };
  return { ...s, open, body, close };
}

for (const [command, end] of [["reset-password", resetPassword], ["remove", removeUser]] as const) {
  test(`AC-1: user ${command} closes the user's open pages, and nothing typed there afterwards is stored`, async () => {
    const s = await live(`${command}@example.org`);
    try {
      const tab = await s.open(s.cookie);
      type(tab.document, "before");
      await until("the first text arrives", () => s.body().includes("before"));
      s.collab.closeEndedSessions();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(tab.state.closed, false, "a valid session keeps its connection");

      await end(s.auth, s.email);
      s.collab.closeEndedSessions();
      await until("the connection closes", () => tab.state.closed);
      type(tab.document, "afterwards");
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!s.body().includes("afterwards"));
    } finally {
      s.close();
    }
  });
}

test("AC-1: changing the password closes the open pages of the user's other devices, not of this one", async () => {
  const s = await live("devices@example.org");
  try {
    const other = await s.open(sessionCookie(await signIn(s.app, s.email, s.password)));
    const response = await s.app.request("/api/auth/change-password", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: s.cookie },
      body: JSON.stringify({ currentPassword: s.password, newPassword: "another-long-password", revokeOtherSessions: true }),
    });
    assert.equal(response.status, 200);
    const mine = await s.open(sessionCookie(response));
    s.collab.closeEndedSessions();
    await until("the other device's connection closes", () => other.state.closed);
    assert.equal(mine.state.closed, false);
  } finally {
    s.close();
  }
});

test("AC-1: an expired session's open page closes too", async () => {
  const s = await live("expired@example.org");
  try {
    const tab = await s.open(s.cookie);
    s.db.prepare(`update session set "expiresAt" = ?`).run(new Date(Date.now() - 1000).toISOString());
    s.collab.closeEndedSessions();
    await until("the connection closes", () => tab.state.closed);
  } finally {
    s.close();
  }
});

test("AC-1: a change-event stream ends with its session and sends nothing after that", { timeout: 10_000 }, async () => {
  const s = await signedIn("stream@example.org", "Stella");
  const response = await s.app.request("/api/events", { headers: { cookie: s.cookie } });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let received = "";
  while (!received.includes("event: ready")) received += (await reader.read()).value;
  await resetPassword(s.auth, s.email);
  s.events.emit({ type: "tree" });
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    received += value;
  }
  assert.ok(!received.includes("event: change"));
});
