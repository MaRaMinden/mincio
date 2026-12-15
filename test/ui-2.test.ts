import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { ROOT } from "./helpers.ts";

const TOKENS = join("src", "client", "tokens.css");
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("UI-2: no colour value appears outside the tokens file", () => {
  const offenders: string[] = [];
  for (const path of files(join(ROOT, "src"))) {
    const rel = relative(ROOT, path);
    if (rel === TOKENS || !/\.(css|ts|tsx)$/.test(rel)) continue;
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, i) => {
        // "#root" and other ids are not colours: only hex digits count.
        if (COLOR.test(line.replace(/#[a-z][\w-]*[g-z][\w-]*/gi, ""))) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(offenders, [], "use a variable from src/client/tokens.css instead");
});
