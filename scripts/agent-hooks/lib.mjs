//
// Shared by the agent hooks in this folder (wired up in .claude/settings.json).
//
// A hook gets one JSON object on stdin describing the tool call. It answers
// with its exit code: 0 lets the call through, 2 blocks it (before the tool)
// or reports a problem (after the tool), and stderr is shown to the agent.
//
// A hook must never break a session because of its own fault: on input it
// cannot read, it lets the call through.

import { readFileSync } from "node:fs";
import path from "node:path";

export function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
}

/** The path of the edited file relative to the repository, or null if outside it. */
export function repoPath(input) {
  const file = input?.tool_input?.file_path;
  if (typeof file !== "string" || file === "") return null;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const rel = path.relative(root, path.resolve(root, file));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

export function block(message) {
  console.error(message);
  process.exit(2);
}
