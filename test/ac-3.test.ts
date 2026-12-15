import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.ts";

const isPublic = (path: string) => path.startsWith("/api/auth/") || path === "/api/config";

test("AC-3: every non-public /api route returns 401 without credentials", async () => {
  const { app } = setup();
  const routes = app.routes.filter(
    (r) => r.path.startsWith("/api/") && !r.path.includes("*") && !isPublic(r.path) && r.method !== "ALL",
  );
  assert.ok(routes.length > 0, "the route list should contain protected routes");
  for (const route of routes) {
    const response = await app.request(route.path, { method: route.method });
    assert.equal(response.status, 401, `${route.method} ${route.path} should answer 401`);
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ["error"], `${route.method} ${route.path} should return no data`);
  }
});

test("AC-3: an unknown /api path also answers 401 without credentials", async () => {
  const { app } = setup();
  assert.equal((await app.request("/api/does-not-exist")).status, 401);
});
