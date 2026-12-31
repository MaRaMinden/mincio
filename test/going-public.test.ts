import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

test("the repository has what strangers need: contributing guide, security policy, one bug template", () => {
  for (const file of ["CONTRIBUTING.md", "SECURITY.md", ".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/config.yml"]) {
    assert.ok(existsSync(join(ROOT, file)), `${file} exists`);
  }
  assert.match(read("SECURITY.md"), /private/i);
  assert.match(read(".github/ISSUE_TEMPLATE/config.yml"), /blank_issues_enabled:\s*false/);
});

test("README states who mincio is built for", () => {
  assert.match(read("README.md"), /one team of up to 10/i);
});

test("the spec and docs/architecture.md name no team and link no private canvas", () => {
  const spec = readdirSync(join(ROOT, "docs/spec")).map((f) => `docs/spec/${f}`);
  for (const file of ["SPEC.md", "docs/architecture.md", ...spec]) {
    const text = read(file);
    assert.doesNotMatch(text, /allerleih/i, file);
    assert.doesNotMatch(text, /claude\.ai\/artifact/i, file);
  }
});
