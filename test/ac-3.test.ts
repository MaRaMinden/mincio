import assert from "node:assert/strict";
import { connect } from "node:net";
import { test } from "node:test";
import { createServer, request } from "node:http";
import { isPublicApiRoute } from "../src/server/app.ts";
import { createCollab } from "../src/server/collab.ts";
import { addUser } from "../src/server/users.ts";
import { sessionCookie, setup, signIn } from "./helpers.ts";

test("AC-3: every non-public /api route returns 401 without credentials", async () => {
  const { app } = setup();
  const routes = app.routes.filter(
    (r) => r.path.startsWith("/api/") && !r.path.includes("*") && !isPublicApiRoute(r.path) && r.method !== "ALL",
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

/** Sends a WebSocket upgrade to /api/collab and resolves with the HTTP status the server answers. */
async function collabUpgradeStatus(headers: Record<string, string> = {}, instance = setup()): Promise<number> {
  const collab = createCollab(instance.db, instance.auth, instance.config);
  const server = createServer();
  server.on("upgrade", collab.upgrade);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  try {
    return await new Promise<number>((resolve, reject) => {
      const req = request({
        port,
        path: "/api/collab",
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          origin: "http://localhost:3000",
          ...headers,
        },
      });
      req.on("upgrade", (res, socket) => {
        socket.destroy();
        resolve(res.statusCode ?? 0);
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("AC-3: the collaboration WebSocket answers 401 without a session", async () => {
  assert.equal(await collabUpgradeStatus(), 401);
});

test("AC-3: the collaboration WebSocket opens for a signed-in user", async () => {
  // The session must live in the same database the WebSocket checks.
  const instance = setup();
  const password = await addUser(instance.auth, "ws@example.org", "Wes");
  const cookie = sessionCookie(await signIn(instance.app, "ws@example.org", password));
  assert.equal(await collabUpgradeStatus({ cookie }, instance), 101);
});

test("AC-3: /files/<id> returns 401 without credentials, also for an image that exists", async () => {
  const instance = setup();
  const password = await addUser(instance.auth, "files@example.org", "Fay");
  const cookie = sessionCookie(await signIn(instance.app, "files@example.org", password));
  const id = "01900000-0000-7000-8000-000000000001";
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const put = await instance.app.request(`/api/files/${id}`, { method: "PUT", headers: { cookie }, body: png });
  assert.equal(put.status, 200);
  assert.equal((await instance.app.request(`/files/${id}`, { headers: { cookie } })).status, 200);
  for (const path of [`/files/${id}`, "/files/does-not-exist"]) {
    const response = await instance.app.request(path);
    assert.equal(response.status, 401, `GET ${path} should answer 401`);
    assert.deepEqual(Object.keys(await response.json()), ["error"], `GET ${path} should return no data`);
  }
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

test("AC-3: a connection that drops while its session is checked does not stop the server", async () => {
  // Without a handler, the socket's error is an uncaught exception, which ends the process.
  const instance = setup();
  const server = createServer();
  server.on("upgrade", instance.collab.upgrade);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  const uncaught: Error[] = [];
  const note = (error: Error) => void uncaught.push(error);
  process.on("uncaughtException", note);
  try {
    for (let i = 0; i < 30; i++) {
      const client = connect(port, "localhost");
      client.on("error", () => {});
      await new Promise<void>((resolve) => client.once("connect", resolve));
      client.write(
        "GET /api/collab HTTP/1.1\r\nHost: localhost\r\nOrigin: http://localhost:3000\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
      );
      await new Promise((resolve) => (i % 2 ? setImmediate(resolve) : setTimeout(resolve, i % 5)));
      client.resetAndDestroy();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.deepEqual(uncaught.map((error) => error.message), []);
  } finally {
    process.off("uncaughtException", note);
    server.closeAllConnections();
    server.close();
  }
});
