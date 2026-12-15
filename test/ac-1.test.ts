import assert from "node:assert/strict";
import { test } from "node:test";
import { uuidv7 } from "../src/shared/uuid.ts";
import { addUser, removeUser, resetPassword } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

test("AC-1: user add creates an account whose generated password signs in", async () => {
  const { auth, app } = setup();
  const password = await addUser(auth, "Ana@Example.org", "Ana");
  assert.ok(password.length >= 12);
  const response = await signIn(app, "ana@example.org", password);
  assert.equal(response.status, 200);
  const me = await app.request("/api/me", { headers: { cookie: sessionCookie(response) } });
  assert.equal((await me.json()).email, "ana@example.org");
});

test("AC-1: user add refuses an email that already has an account", async () => {
  const { auth } = setup();
  await addUser(auth, "ana@example.org");
  await assert.rejects(addUser(auth, "ana@example.org"), /already exists/);
});

test("AC-1: there is no sign-up page", async () => {
  const { app } = setup();
  const response = await app.request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ email: "new@example.org", password: "a-long-password-123", name: "New" }),
  });
  assert.notEqual(response.status, 200);
});

test("AC-1: user reset-password sets a new password and ends all sessions", async () => {
  const { auth, app } = setup();
  const oldPassword = await addUser(auth, "ben@example.org");
  const cookie = sessionCookie(await signIn(app, "ben@example.org", oldPassword));
  const newPassword = await resetPassword(auth, "ben@example.org");
  assert.notEqual(newPassword, oldPassword);
  assert.equal((await app.request("/api/me", { headers: { cookie } })).status, 401);
  assert.notEqual((await signIn(app, "ben@example.org", oldPassword)).status, 200);
  assert.equal((await signIn(app, "ben@example.org", newPassword)).status, 200);
});

test("AC-1: user remove deletes the account and its sessions; the user's pages stay", async () => {
  const { auth, app, db } = setup();
  const password = await addUser(auth, "cem@example.org");
  const cookie = sessionCookie(await signIn(app, "cem@example.org", password));
  const pageId = uuidv7();
  const created = await app.request("/api/mutations", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ type: "page.create", id: pageId, parentId: null, title: "Cem's notes" }),
  });
  assert.equal(created.status, 200);
  await removeUser(auth, "cem@example.org");
  assert.equal((await app.request("/api/me", { headers: { cookie } })).status, 401);
  assert.notEqual((await signIn(app, "cem@example.org", password)).status, 200);
  const page = db.prepare("select title, deleted_at, created_by from pages where id = ?").get(pageId);
  assert.deepEqual({ ...(page as object) }, { title: "Cem's notes", deleted_at: null, created_by: null });
});

test("AC-1: user remove of an unknown email fails with a clear message", async () => {
  const { auth } = setup();
  await assert.rejects(removeUser(auth, "nobody@example.org"), /No account for nobody@example.org/);
});

test("AC-1: user remove deletes the user's API keys", async () => {
  const { auth, app, db } = setup();
  const password = await addUser(auth, "dina@example.org");
  const cookie = sessionCookie(await signIn(app, "dina@example.org", password));
  const created = await app.request("/api/auth/api-key/create", {
    method: "POST",
    headers: { cookie, "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ name: "laptop" }),
  });
  assert.equal(created.status, 200);
  const { key } = (await created.json()) as { key: string };
  assert.equal((db.prepare("select count(*) as n from apikey").get() as { n: number }).n, 1);
  await removeUser(auth, "dina@example.org");
  assert.equal((db.prepare("select count(*) as n from apikey").get() as { n: number }).n, 0);
  const mcp = await app.request("/mcp", { method: "POST", headers: { authorization: `Bearer ${key}` } });
  assert.equal(mcp.status, 401);
});
