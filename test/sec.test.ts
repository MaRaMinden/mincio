import assert from "node:assert/strict";
import { test } from "node:test";
import { addUser } from "../src/server/users.ts";
import { setup, signIn } from "./helpers.ts";

test("SEC-1: passwords are stored hashed, never in plain text", async () => {
  const { auth, db } = setup();
  const password = await addUser(auth, "dana@example.org");
  const rows = db.prepare("SELECT password FROM account WHERE password IS NOT NULL").all() as { password: string }[];
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].password, password);
  assert.ok(!rows[0].password.includes(password));
});

test("SEC-1: the session cookie is HttpOnly and SameSite", async () => {
  const { auth, app } = setup();
  const password = await addUser(auth, "eli@example.org");
  const cookies = (await signIn(app, "eli@example.org", password)).headers.getSetCookie();
  const session = cookies.find((c) => c.includes("session_token"));
  assert.ok(session, "a session cookie is set");
  assert.match(session, /HttpOnly/i);
  assert.match(session, /SameSite=(Lax|Strict)/i);
});

test("SEC-2: responses carry a Content Security Policy without inline scripts", async () => {
  const { app } = setup();
  for (const path of ["/health", "/api/config", "/api/me"]) {
    const csp = (await app.request(path)).headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'self'/, `${path} has a CSP`);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/, `${path} allows no inline scripts`);
  }
});
