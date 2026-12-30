import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addUser } from "../src/server/users.ts";
import { ROOT, setup, signIn } from "./helpers.ts";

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

test("SEC-1: with TRUSTED_PROXIES, a spoofed X-Forwarded-For entry does not change the address used for rate limiting", async () => {
  const { auth, app } = setup({ env: { TRUSTED_PROXIES: "127.0.0.1, 10.0.0.2" } });
  (await auth.$context).rateLimit.enabled = true; // Better Auth limits only in production by default
  const attempt = async (forwardedFor: string) => {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": forwardedFor },
      body: JSON.stringify({ email: "nobody@example.org", password: "not-the-password" }),
    });
    return response.status;
  };
  // The proxies appended the real address 203.0.113.7; the client invents a new first entry every time.
  const statuses: number[] = [];
  for (let i = 1; i <= 4; i++) statuses.push(await attempt(`198.51.100.${i}, 203.0.113.7, 10.0.0.2`));
  assert.deepEqual(statuses, [401, 401, 401, 429]);
  assert.equal(await attempt("203.0.113.7, 203.0.113.8"), 401, "another client has its own limit");
});

test("SEC-2: responses carry a Content Security Policy without inline scripts", async () => {
  const { app } = setup();
  for (const path of ["/health", "/api/config", "/api/me"]) {
    const csp = (await app.request(path)).headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'self'/, `${path} has a CSP`);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/, `${path} allows no inline scripts`);
  }
});

const CLIENT_DIR = join(ROOT, "dist", "client");

/** Every URL the production server answers with HTML: the routes of the React app (read from App.tsx, so a new route is covered automatically) plus unknown paths. */
function htmlPaths(): string[] {
  const routes = [...readFileSync(join(ROOT, "src", "client", "App.tsx"), "utf8").matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(routes.length >= 4, "found the client routes");
  const concrete = routes.map((r) => r.replace(/:\w+/g, "0190a000-0000-7000-8000-000000000000").replace(/\*/g, "no/such/page"));
  return ["/", "/index.html", "/sign-in", "/p/not-a-page", "/deeply/nested/unknown/path", ...concrete];
}

function assertNoInlineScripts(csp: string, label: string) {
  assert.match(csp, /script-src 'self'/, `${label} has a CSP with script-src`);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/, `${label} allows no inline scripts`);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-eval/, `${label} allows no eval`);
  assert.doesNotMatch(csp, /default-src[^;]*unsafe-inline/, `${label} default-src allows no inline scripts`);
}

test("SEC-2: every HTML response carries the policy header", async () => {
  assert.ok(existsSync(CLIENT_DIR), "run `npm run build` before the tests");
  const { app } = setup({ clientDir: CLIENT_DIR });
  for (const path of htmlPaths()) {
    const response = await app.request(path);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/, `${path} is HTML`);
    assertNoInlineScripts(response.headers.get("content-security-policy") ?? "", path);
  }
});

test("SEC-2: HTML error responses and other methods carry the policy header too", async () => {
  const { app } = setup({ clientDir: CLIENT_DIR });
  for (const [method, path] of [["POST", "/"], ["HEAD", "/"], ["GET", "/missing.js"], ["GET", "/assets/missing.js"], ["GET", "/api/nothing"], ["GET", "/mcp"]]) {
    const response = await app.request(path, { method });
    assertNoInlineScripts(response.headers.get("content-security-policy") ?? "", `${method} ${path} (${response.status})`);
  }
});

test("SEC-2: the built index.html contains no inline script", () => {
  assert.ok(existsSync(CLIENT_DIR), "run `npm run build` before the tests");
  const html = readFileSync(join(CLIENT_DIR, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0, "index.html loads a script");
  for (const [, attributes, body] of scripts) {
    assert.match(attributes, /\bsrc="/, "every script is loaded from a file");
    assert.equal(body.trim(), "", "no script has a body");
  }
  assert.doesNotMatch(html, /\son\w+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html, /javascript:/i, "no javascript: URLs");
});

test("SEC-2: pasted HTML with scripts and event handlers comes out of the page schema without them", async () => {
  const { getSchema } = await import("@tiptap/core");
  const { DOMParser } = await import("@tiptap/pm/model");
  const { Window } = await import("happy-dom");
  const { elementExtensions } = await import("../src/shared/elements.ts");
  const window = new Window();
  window.document.body.innerHTML =
    '<p onclick="x()">Hello <script>alert(1)</script><iframe src="https://evil.example"></iframe></p><img src="x" onerror="alert(1)"><a href="javascript:alert(1)" onclick="x()">link</a><style>p{}</style><form action="/x"><input name="a"></form>';
  const parsed = DOMParser.fromSchema(getSchema(elementExtensions)).parse(window.document.body as unknown as Node);
  const json = JSON.stringify(parsed.toJSON());
  assert.doesNotMatch(json, /onerror|onclick|iframe|<script|\bform\b|input/i);
  assert.doesNotMatch(json, /"href":"javascript:/i);
});
