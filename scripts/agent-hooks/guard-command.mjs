//
// Before a shell command: refuse the few commands that are always wrong in
// this repository, and say what to run instead.

import { block, readInput } from "./lib.mjs";

const raw = readInput()?.tool_input?.command;
if (typeof raw !== "string") process.exit(0);

// Text that is data, not a command, is removed first: the body of a heredoc
// and anything in quotes (a commit message, a file being written). The cost:
// a command hidden in a string, such as `sh -c "npm install"`, gets through.
// This guard catches habits, not intent.
const command = raw
  .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2(?=\s|$)/g, "")
  .replace(/"(?:[^"\\]|\\.)*"/g, '""')
  .replace(/'[^']*'/g, "''");

// Where a command starts: at the beginning, on a new line, or after a shell
// separator. So "pnpm" does not match "npm", and "pip.txt" does not match
// "pip".
const START = "(^|[\\n;&|(]\\s*)(sudo\\s+)?";
const runs = (name) => new RegExp(`${START}${name}(\\s|$)`).test(command);

if (runs("npm") || runs("npx") || runs("yarn")) {
  block("This repository uses pnpm. Use `pnpm install`, `pnpm run <script>` or `pnpm exec <tool>`.");
}
if (runs("pip") || runs("pip3") || /\bpython3?\s+-m\s+pip\b/.test(command)) {
  block("The budgets service uses uv. From services/budgets/ use `uv add <package>`, `uv sync` or `uv run <tool>`.");
}
// The flag itself (`-f`, `-fl`, `-lf`), not a hyphen inside a process name.
if (new RegExp(`${START}(pkill|pgrep)\\s([^|;&\\n]*\\s)?-[a-zA-Z]*f[a-zA-Z]*(\\s|$)`).test(command)) {
  block("A match on the full command line also matches the shell running this command. Stop the dev servers by port: `fuser -k 3000/tcp 8787/tcp`, or use `kill <pid>`.");
}
if (new RegExp(`${START}git\\s+add\\s+(-A|--all|\\.)(\\s|$)`).test(command)) {
  block("Add files by path, or `git add -u` for tracked files. `git add -A` also stages local files that do not belong in a commit.");
}
