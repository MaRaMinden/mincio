// Creates one GitHub issue per requirement in SPEC.md, in its GitHub milestone,
// using the GitHub CLI's REST calls (gh api). Run from the repo root:
//
//   node scripts/create-issues.ts            show what would be created
//   node scripts/create-issues.ts --create   create the milestones and issues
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

// Milestone titles and descriptions come from the table in "Milestones, publishing and hosting":
// | M0 · Foundation | scope | gate |
const milestones = new Map<string, { title: string; description: string }>();
for (const line of spec) {
  const row = line.match(/^\| (M\d) · ([^|]+?) \| ([^|]+?) \| ([^|]+?) \|$/);
  if (row) milestones.set(row[1], { title: `${row[1]} · ${row[2]}`, description: `${row[3]}. Gate: ${row[4]}.` });
}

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
// Milestone number by its short name ("M0"), creating missing milestones from the table.
const numbers = new Map<string, string>();
for (const line of gh("--paginate", `repos/${repo}/milestones?state=all&per_page=100`, "--jq", '.[] | "\\(.number) \\(.title)"').split("\n")) {
  const m = line.match(/^(\d+) (M\d)\b/);
  if (m) numbers.set(m[2], m[1]);
}
for (const short of new Set(issues.map((i) => i.milestone))) {
  if (numbers.has(short)) continue;
  const m = milestones.get(short);
  if (!m) throw new Error(`${short} is not in the milestone table in SPEC.md`);
  numbers.set(short, gh(`repos/${repo}/milestones`, "-f", `title=${m.title}`, "-f", `description=${m.description}`, "--jq", ".number").trim());
}
for (const issue of issues) {
  if (existing.has(issue.title)) {
    console.log(`exists  ${issue.title}`);
    continue;
  }
  gh(`repos/${repo}/issues`, "-f", `title=${issue.title}`, "-f", `body=${issue.body}`, "-F", `milestone=${numbers.get(issue.milestone)}`);
  console.log(`created ${issue.title}`);
}
