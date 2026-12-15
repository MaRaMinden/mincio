// Creates one GitHub issue per requirement in SPEC.md, labelled with its
// milestone, using the GitHub CLI's REST calls (gh api). Run from the repo root:
//
//   node scripts/create-issues.ts            show what would be created
//   node scripts/create-issues.ts --create   create the labels and issues
//
// Issues that already exist (same title) are skipped. GitHub lists new issues with a
// delay, so wait a minute before running it again, or it may create duplicates.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repo = process.env.GITHUB_REPOSITORY ?? "MaRaMinden/suction";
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
      `Source of truth: [SPEC.md](https://github.com/${repo}/blob/main/SPEC.md) (${id}). Done when every check above passes in CI and each test names ${id}.`,
    ].join("\n"),
  });
}

const create = process.argv.includes("--create");
if (!create) {
  for (const issue of issues) console.log(`[${issue.milestone}] ${issue.title}`);
  console.log(`\n${issues.length} issues. Run with --create to create them.`);
  process.exit(0);
}

// REST calls only (gh api), so this also works where GitHub's GraphQL API is unavailable.
const gh = (...args: string[]) => execFileSync("gh", ["api", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const existing = new Set(
  gh("--paginate", `repos/${repo}/issues?state=all&per_page=100`, "--jq", ".[].title").split("\n").filter(Boolean),
);
const labels = new Set(gh("--paginate", `repos/${repo}/labels?per_page=100`, "--jq", ".[].name").split("\n"));
for (const milestone of new Set(issues.map((i) => i.milestone))) {
  if (!labels.has(milestone)) {
    gh(`repos/${repo}/labels`, "-f", `name=${milestone}`, "-f", "color=3b6fd4", "-f", `description=Milestone ${milestone}`);
  }
}
for (const issue of issues) {
  if (existing.has(issue.title)) {
    console.log(`exists  ${issue.title}`);
    continue;
  }
  gh(`repos/${repo}/issues`, "-f", `title=${issue.title}`, "-f", `body=${issue.body}`, "-f", `labels[]=${issue.milestone}`);
  console.log(`created ${issue.title}`);
}
