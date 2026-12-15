import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { ROOT } from "./helpers.ts";

const LIMIT = 200 * 1024;

test("NF-1: the first load of the app is at most 200 KB of gzipped JavaScript", () => {
  const dist = join(ROOT, "dist", "client");
  assert.ok(existsSync(dist), "run `npm run build` before the tests");
  const html = readFileSync(join(dist, "index.html"), "utf8");
  // Only the scripts index.html loads count; chunks loaded later (the editor) do not.
  const scripts = [...html.matchAll(/<script[^>]+src="\/([^"]+\.js)"/g), ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/([^"]+\.js)"/g)].map((m) => m[1]);
  assert.ok(scripts.length > 0, "index.html loads at least one script");
  const total = scripts.reduce((sum, file) => sum + gzipSync(readFileSync(join(dist, file))).length, 0);
  assert.ok(total <= LIMIT, `first load is ${(total / 1024).toFixed(1)} KB gzipped, limit is 200 KB`);
  assert.ok(readdirSync(join(dist, "assets")).length > 0);
});
