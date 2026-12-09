//
// Keeps the files that steer coding agents true. Part of `pnpm run check`.
//
// These files are instructions nobody executes, so nothing else notices when
// they rot. This fails when:
//
//   1. an AGENTS.md has no CLAUDE.md beside it that imports it (Claude Code
//      reads CLAUDE.md; every other agent reads AGENTS.md; one text for both);
//   2. a file is over its size limit (a long file is followed less well);
//   3. a file names a repository path that does not exist;
//   4. a skill exists that the root AGENTS.md does not list, or the reverse.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".git", ".output", ".venv", "dist", "test-results"]);

// Paths that exist only after a command has run, or only on a failure.
const NOT_IN_A_FRESH_CHECKOUT = [
  "src/paraglide/",
  "test-results/",
  "e2e-logs/",
  "playwright-report/",
];

const LIMITS = { root: 200, nested: 120, skill: 80, other: 200 };

function walk(dir, found = []) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, found);
    else found.push(rel);
  }
  return found;
}

const all = walk(".");
const agentsFiles = all.filter((f) => path.basename(f) === "AGENTS.md");
const skillFiles = all.filter((f) => /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(f));
const subagentFiles = all.filter((f) => /^\.claude\/agents\/[^/]+\.md$/.test(f));
const steeringFiles = [
  ...agentsFiles,
  ...agentsFiles.map((f) => path.posix.join(path.dirname(f), "CLAUDE.md")),
  "CODING_STANDARDS.md",
  ...skillFiles,
  ...subagentFiles,
].filter((f) => existsSync(path.join(ROOT, f)));

const problems = [];
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");

// 1. Every AGENTS.md has a CLAUDE.md that imports it.
for (const file of agentsFiles) {
  const claude = path.posix.join(path.dirname(file), "CLAUDE.md");
  if (!existsSync(path.join(ROOT, claude))) {
    problems.push(`${claude} is missing. Create it with the single line: @AGENTS.md`);
    continue;
  }
  const text = read(claude);
  if (text.split("\n")[0].trim() !== "@AGENTS.md") {
    problems.push(`${claude} must start with the line "@AGENTS.md" so Claude Code reads ${file}.`);
  }
  if (file !== "AGENTS.md" && text.trim() !== "@AGENTS.md") {
    problems.push(`${claude} must contain only "@AGENTS.md". Put the rules in ${file}.`);
  }
}

// 2. Size limits.
for (const file of steeringFiles) {
  const lines = read(file).split("\n").length;
  const limit =
    file === "AGENTS.md" ? LIMITS.root
    : path.basename(file) === "AGENTS.md" ? LIMITS.nested
    : path.basename(file) === "SKILL.md" ? LIMITS.skill
    : LIMITS.other;
  if (lines > limit) {
    problems.push(`${file} has ${lines} lines; the limit is ${limit}. Move area rules to that area's AGENTS.md and procedures to a skill.`);
  }
}

// 3. Every repository path named in backticks exists.
function looksLikePath(token) {
  if (/[\s<>*…|$(){}=,]/.test(token)) return false; // a command, a pattern or a placeholder
  if (/^(https?:|#|@|\/|\.\/|-)/.test(token)) return false; // a URL, an import alias, a route, a flag
  if (!token.includes("/")) return token.endsWith(".md"); // a bare name: documents only
  // `react/exhaustive-deps` is a lint rule, not a path: the first part must
  // be a folder of the repository (or one that a command creates).
  const first = token.split("/")[0];
  return (
    existsSync(path.join(ROOT, first)) ||
    NOT_IN_A_FRESH_CHECKOUT.some((p) => p.startsWith(`${first}/`))
  );
}

function exists(token, fromFile) {
  if (NOT_IN_A_FRESH_CHECKOUT.some((p) => token.startsWith(p))) return true;
  const clean = token.replace(/[.:]+$/, "");
  for (const base of [ROOT, path.join(ROOT, path.dirname(fromFile))]) {
    const full = path.join(base, clean);
    if (existsSync(full)) return true;
    // `docs/adr/0001` names the file `docs/adr/0001-<title>.md`.
    const dir = path.dirname(full);
    const prefix = `${path.basename(full)}-`;
    if (existsSync(dir) && readdirSync(dir).some((n) => n.startsWith(prefix))) return true;
  }
  return false;
}

for (const file of steeringFiles) {
  const text = read(file).replace(/```[\s\S]*?```/g, "");
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const token = match[1];
    if (looksLikePath(token) && !exists(token, file)) {
      problems.push(`${file} names \`${token}\`, which does not exist.`);
    }
  }
}

// 4. The skills on disk are the skills the root guide lists.
const rootGuide = existsSync(path.join(ROOT, "AGENTS.md")) ? read("AGENTS.md") : "";
for (const file of skillFiles) {
  if (!rootGuide.includes(file)) {
    problems.push(`${file} is not listed under "Procedures" in AGENTS.md.`);
  }
}

if (problems.length > 0) {
  console.error(`\n✖ The agent guidance files need attention:\n\n${problems.map((p) => `  - ${p}`).join("\n")}\n`);
  process.exit(1);
}
