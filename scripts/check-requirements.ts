// Lists every requirement ID in docs/spec/ with its milestone, whether its checks
// are automated or manual, and whether a test names it.
//
//   node scripts/check-requirements.ts            report only (CI)
//   node scripts/check-requirements.ts --strict M1  fail if an automated ID of M0..M1 has no test
//
// Fails if the list of requirements in SPEC.md and the files in docs/spec/ differ.
//
// A test "names" an ID when its title starts with it: test("DB-3: deleting a row hides its links", ...).
//
// An ID only mentioned in another test's title or body does not count.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SPEC_DIR = join(ROOT, "docs/spec");
type Req = { id: string; milestone: string; checks: string[] };

function parseSpec(file: string): Req[] {
  const reqs: Req[] = [];
  let current: Req | null = null;
  for (const line of readFileSync(join(SPEC_DIR, file), "utf8").split("\n")) {
    const head = line.match(/^\*\*([A-Z]{2,3}-\d+) · [^*]+\*\* \((M\d)/);
    if (head) {
      current = { id: head[1], milestone: head[2], checks: [] };
      reqs.push(current);
      continue;
    }
    // Non-functional targets are table rows: | NF-2 | what | target | checked by |
    const row = line.match(/^\| (NF-\d+) \|.*\| ([a-z0-9]+): [^|]*\|\s*$/);
    if (row) {
      reqs.push({ id: row[1], milestone: "M3", checks: [row[2]] });
      current = null;
      continue;
    }
    if (/^#{1,3} /.test(line)) current = null;
    const check = line.match(/^- (unit|e2e|mcp|manual)\b/);
    if (current && check) current.checks.push(check[1]);
  }
  return reqs;
}

/** The IDs SPEC.md lists for a file, in the row of its table that links to it. */
function listedIds(file: string): string[] {
  const row = readFileSync(join(ROOT, "SPEC.md"), "utf8").split("\n").find((l) => l.startsWith("| [") && l.includes(`](docs/spec/${file})`));
  return row?.match(/\b[A-Z]{2,3}-\d+\b/g) ?? [];
}

function testedIds(): Set<string> {
  const ids = new Set<string>();
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  for (const dir of ["test", "e2e"]) {
    for (const file of walk(join(ROOT, dir)).filter((f) => /\.(test|spec)\.ts$/.test(f))) {
      for (const m of readFileSync(file, "utf8").matchAll(/\btest(?:\.\w+)?\(\s*["`]([A-Z]{2,3}-\d+):/g)) ids.add(m[1]);
    }
  }
  return ids;
}

const reqs: Req[] = [];
let listErrors = 0;
for (const file of readdirSync(SPEC_DIR).filter((f) => f.endsWith(".md")).sort()) {
  const found = parseSpec(file);
  reqs.push(...found);
  const inFile = found.map((r) => r.id).sort().join(", ");
  const listed = listedIds(file).sort().join(", ");
  if (inFile !== listed) {
    listErrors++;
    console.error(`docs/spec/${file} holds ${inFile || "nothing"}, but SPEC.md lists ${listed || "nothing"} for it.`);
  }
}
const tested = testedIds();
const strictIndex = process.argv.indexOf("--strict");
const upTo = strictIndex > -1 ? Number(process.argv[strictIndex + 1]?.replace("M", "")) : null;

let missing = 0;
// Every milestone the spec names, in order (M4 and later hold requirements beyond the core of v1, such as AI-6).
const milestones = [...new Set(reqs.map((r) => r.milestone))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
for (const milestone of milestones) {
  const inMilestone = reqs.filter((r) => r.milestone === milestone);
  if (!inMilestone.length) continue;
  console.log(`\n${milestone}`);
  for (const r of inMilestone) {
    const manualOnly = r.checks.length > 0 && r.checks.every((c) => c === "manual");
    const status = manualOnly ? "manual check" : tested.has(r.id) ? "tested" : "NO TEST YET";
    console.log(`  ${r.id.padEnd(7)} ${status}`);
    if (status === "NO TEST YET" && upTo !== null && Number(milestone.slice(1)) <= upTo) missing++;
  }
}
console.log(`\n${reqs.length} requirements in docs/spec/`);
if (listErrors > 0) process.exit(1);
if (upTo !== null && missing > 0) {
  console.error(`${missing} automated requirement(s) up to M${upTo} have no test.`);
  process.exit(1);
}
