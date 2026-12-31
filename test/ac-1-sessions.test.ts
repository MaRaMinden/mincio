import assert from "node:assert/strict";
import { test } from "node:test";
import { removeUser, resetPassword } from "../src/server/users.ts";
import { openPage, sessionCookie, signedIn, signIn, typeParagraph, until } from "./helpers.ts";

for (const [command, end] of [["reset-password", resetPassword], ["remove", removeUser]] as const) {
  test(`AC-1: user ${command} closes the user's open pages, and nothing typed there afterwards is stored`, async () => {
    const s = await openPage(`${command}@example.org`);
    try {
      const tab = await s.open(s.cookie);
      typeParagraph(tab.document, "before");
      await until("the first text arrives", () => s.body().includes("before"));
      s.collab.closeEndedSessions();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(tab.state.closed, false, "a valid session keeps its connection");

      await end(s.auth, s.email);
      s.collab.closeEndedSessions();
      await until("the connection closes", () => tab.state.closed);
      typeParagraph(tab.document, "afterwards");
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!s.body().includes("afterwards"));
    } finally {
      s.close();
    }
  });
}

test("AC-1: changing the password closes the open pages of the user's other devices, not of this one", async () => {
  const s = await openPage("devices@example.org");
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
  const s = await openPage("expired@example.org");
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
