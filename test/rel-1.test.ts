import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { dockerTags } from "../scripts/release-tags.ts";
import { VERSION } from "../src/server/version.ts";
import { ROOT, running, setup } from "./helpers.ts";

test("REL-1: /health reports the build version, which is the version in package.json", async () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
  assert.equal(VERSION, pkg.version);
  const body = (await (await setup().app.request("/health")).json()) as { ok: boolean; version: string };
  assert.deepEqual(body, { ok: true, version: VERSION, sha: null });
});

test("REL-1: /health reports the git SHA the image was built with", async (t) => {
  process.env.GIT_SHA = "0123456789abcdef0123456789abcdef01234567";
  t.after(() => delete process.env.GIT_SHA);
  const body = (await (await setup().app.request("/health")).json()) as { sha: string };
  assert.equal(body.sha, "0123456789abcdef0123456789abcdef01234567");
});

test("REL-1: /health answers 503 when the database query fails", async () => {
  const { app, db } = setup();
  db.close();
  const response = await app.request("/health");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, version: VERSION, sha: null });
});

test("REL-1: the MCP server info reports the same version", async () => {
  const { url, cookie, close } = await running();
  const client = new Client({ name: "mincio-test", version: "0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { cookie } } }));
    assert.deepEqual(client.getServerVersion(), { name: "mincio", version: VERSION });
  } finally {
    await client.close();
    await close();
  }
});

test("REL-1: a release tag publishes :X, :X.Y, :X.Y.Z and :latest", () => {
  assert.deepEqual(dockerTags("v1.2.3"), { version: "1.2.3", tags: ["1", "1.2", "1.2.3", "latest"] });
  assert.deepEqual(dockerTags("v2.0.0").tags, ["2", "2.0", "2.0.0", "latest"]);
});

test("REL-1: a prerelease tag never moves :X, :X.Y or :latest", () => {
  assert.deepEqual(dockerTags("v1.0.0-rc.1"), { version: "1.0.0-rc.1", tags: ["1.0.0-rc.1"] });
  assert.deepEqual(dockerTags("v1.0.0-rc1").tags, ["1.0.0-rc1"]);
});

test("REL-1: a tag that is not vX.Y.Z or vX.Y.Z-suffix is refused", () => {
  for (const tag of ["1.2.3", "v1.2", "v1.2.3.4", "vfoo", "main", "v1.2.3-"]) {
    assert.throws(() => dockerTags(tag), /not a version tag/, tag);
  }
});
