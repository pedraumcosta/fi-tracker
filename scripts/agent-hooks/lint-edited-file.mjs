//
// After an edit: lint the one file that changed and show any finding to the
// agent while the change is fresh. It takes well under a second. The full
// gate is still `pnpm run check`.
//
// Exit code 2 after a tool does not undo the edit; it reports the finding.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { readInput, repoPath } from "./lib.mjs";

const input = readInput();
const file = repoPath(input);
if (!file) process.exit(0);

const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
if (!existsSync(path.join(root, file))) process.exit(0);

let result = null;
if (/\.(ts|tsx|mjs|js|jsx)$/.test(file) && !file.startsWith("services/")) {
  result = spawnSync("pnpm", ["exec", "oxlint", file], { cwd: root, encoding: "utf8" });
} else if (file.startsWith("services/budgets/") && file.endsWith(".py")) {
  const rel = file.slice("services/budgets/".length);
  result = spawnSync("uv", ["run", "--frozen", "ruff", "check", rel], {
    cwd: path.join(root, "services/budgets"),
    encoding: "utf8",
  });
}

// A linter that could not start is not the edit's fault.
if (!result || result.error || result.status === null || result.status === 0) process.exit(0);

console.error(`Lint findings in ${file} (fix them before moving on):\n${result.stdout}${result.stderr}`);
process.exit(2);
