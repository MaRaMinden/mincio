import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT } from "./helpers.ts";

const dist = join(ROOT, "dist", "client");

test("UI-2: the built app contains the Inter font file and its licence, and loads no font from another site", () => {
  assert.ok(existsSync(dist), "run `npm run build` before the tests");
  const assets = readdirSync(join(dist, "assets"));
  assert.ok(assets.some((f) => /^inter-latin-wght-normal.*\.woff2$/.test(f)), "the Latin Inter font is bundled");
  assert.match(readFileSync(join(dist, "licenses", "inter-OFL.txt"), "utf8"), /SIL OPEN FONT LICENSE/i);
  const css = assets.filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(dist, "assets", f), "utf8")).join("\n");
  assert.match(css, /font-family:\s*["']?Inter Variable/);
  assert.doesNotMatch(css, /url\(\s*["']?(https?:)?\/\//, "no font or image is loaded from another site");
});
