// Creates one GitHub issue per requirement in SPEC.md, labelled with its
// milestone, using the GitHub CLI (gh). Run once from the repo root:
//
//   node scripts/create-issues.ts            show what would be created
//   node scripts/create-issues.ts --create   create the labels and issues
//
// Issues that already exist (same title) are skipped, so running it twice is safe.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const spec = readFileSync(join(import.meta.dirname, "..", "SPEC.md"), "utf8").split("\n");
type Issue = { title: string; milestone: string; body: string };
const issues: Issue[] = [];

for (let i = 0; i < spec.length; i++) {
  const head = spec[i].match(/^\*\*([A-Z]{2,3}-\d+) · ([^*]+)\*\* \((M\d)[^)]*\)\.?\s*(.*)$/);
  if (!head) continue;
  const [, id, name, milestone, text] = head;
  // Everything up to the next requirement or heading: more text, then the checks.
  const rest: string[] = [];
  for (let j = i + 1; j < spec.length && !/^\*\*[A-Z]{2,3}-\d+ ·|^#/.test(spec[j]); j++) rest.push(spec[j]);
  issues.push({
    title: `${id} · ${name}`,
    milestone,
    body: [
      `**${id} · ${name}** (${head[0].match(/\((M[^)]*)\)/)![1]}) ${text}`.trim(),
      ...rest,
      "",
      `Source of truth: [SPEC.md](../blob/main/SPEC.md) (${id}). Done when every check above passes in CI and each test names ${id}.`,
    ].join("\n"),
  });
}

const create = process.argv.includes("--create");
if (!create) {
  for (const issue of issues) console.log(`[${issue.milestone}] ${issue.title}`);
  console.log(`\n${issues.length} issues. Run with --create to create them.`);
  process.exit(0);
}

const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
const existing = new Set(
  (JSON.parse(gh("issue", "list", "--state", "all", "--limit", "500", "--json", "title")) as { title: string }[]).map((i) => i.title),
);
for (const milestone of new Set(issues.map((i) => i.milestone))) {
  gh("label", "create", milestone, "--color", "3b6fd4", "--description", `Milestone ${milestone}`, "--force");
}
for (const issue of issues) {
  if (existing.has(issue.title)) {
    console.log(`exists  ${issue.title}`);
    continue;
  }
  gh("issue", "create", "--title", issue.title, "--label", issue.milestone, "--body", issue.body);
  console.log(`created ${issue.title}`);
}
