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

test("AC-3: /mcp returns 401 without credentials", async () => {
  const { app } = setup();
  const initialize = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } },
  });
  const requests: [string, RequestInit][] = [
    ["GET", {}],
    ["POST", { headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: initialize }],
    ["DELETE", {}],
  ];
  for (const [method, init] of requests) {
    const response = await app.request("/mcp", { method, ...init });
    assert.equal(response.status, 401, `${method} /mcp should answer 401`);
    assert.deepEqual(Object.keys(await response.json()), ["error"], `${method} /mcp should return no data`);
  }
});
