import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The hooks in scripts/agent-hooks/ decide whether a coding agent's tool call
// goes through (.claude/settings.json wires them up). A hook that blocks too
// much stops work; one that blocks too little is decoration. Both are tested
// by running the script the way the agent harness does: JSON on stdin, the
// answer in the exit code (0 = go on, 2 = stop and show stderr to the agent).

function run(script: string, input: unknown) {
  const result = spawnSync("node", [join("scripts", "agent-hooks", script)], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: process.cwd() },
  });
  return { code: result.status, message: result.stderr };
}

const edit = (file_path: string) => ({ tool_name: "Edit", tool_input: { file_path } });
const bash = (command: string) => ({ tool_name: "Bash", tool_input: { command } });

describe("protect-generated", () => {
  it.each([
    ["src/routeTree.gen.ts", "pnpm run build"],
    ["src/paraglide/messages.js", "i18n:compile"],
    ["services/budgets/contract.json", "budgets_service.contract"],
    ["drizzle/meta/_journal.json", "drizzle-kit generate"],
    ["pnpm-lock.yaml", "pnpm install"],
    ["services/budgets/uv.lock", "uv lock"],
  ])("stops an edit to %s and names the command", (file, command) => {
    const { code, message } = run("protect-generated.mjs", edit(file));
    expect(code).toBe(2);
    expect(message).toContain(command);
  });

  it("recognises an absolute path inside the repository", () => {
    const file = join(process.cwd(), "src", "routeTree.gen.ts");
    expect(run("protect-generated.mjs", edit(file)).code).toBe(2);
  });

  it.each([
    "src/server/ai.ts",
    "messages/en.json",
    "drizzle/0004_receipts_are_expenses.sql", // a data migration is written by hand
    "/tmp/outside-the-repository/pnpm-lock.yaml",
  ])("lets an edit to %s through", (file) => {
    expect(run("protect-generated.mjs", edit(file)).code).toBe(0);
  });
});

describe("guard-command", () => {
  it.each([
    ["npm install left-pad", "pnpm"],
    ["cd src && npx vitest", "pnpm"],
    ["pip install requests", "uv"],
    ["cd services/budgets && python -m pip install requests", "uv"],
    ["pkill -f vite", "fuser"],
    ["pnpm run build; pgrep -fl node", "fuser"],
    ["git add -A", "by path"],
    ["git status && git add .", "by path"],
    ["cd services/budgets\npip install requests", "uv"], // a new line starts a command
    ["pkill -lf node", "fuser"],
  ])("stops `%s`", (command, hint) => {
    const { code, message } = run("guard-command.mjs", bash(command));
    expect(code).toBe(2);
    expect(message).toContain(hint);
  });

  it.each([
    "pnpm install && pnpm run check",
    "pnpm exec vitest run tests/money.test.ts",
    "cd services/budgets && uv run pytest",
    "git add -u && git add tests/money.test.ts",
    "fuser -k 3000/tcp 8787/tcp",
    "grep -n npm README.md",
    // The words inside a message or a file being written are not a command.
    'git commit -m "stop using pkill -f and git add -A; npm is not used here"',
    "cat pip-notes.txt",
    "pkill node-fetch", // a hyphen in a process name is not the -f flag
    "pgrep my-foo",
  ])("lets `%s` through", (command) => {
    expect(run("guard-command.mjs", bash(command)).code).toBe(0);
  });
});

describe("lint-edited-file", () => {
  it("is quiet for a clean file and for files it does not lint", () => {
    expect(run("lint-edited-file.mjs", edit("src/lib/money.ts")).code).toBe(0);
    expect(run("lint-edited-file.mjs", edit("README.md")).code).toBe(0);
    expect(run("lint-edited-file.mjs", edit("src/does-not-exist.ts")).code).toBe(0);
  });
});

describe("every hook", () => {
  it.each(["protect-generated.mjs", "guard-command.mjs", "lint-edited-file.mjs"])(
    "%s lets the call through when it cannot read its input",
    (script) => {
      expect(run(script, "this is not JSON").code).toBe(0);
      expect(run(script, {}).code).toBe(0);
    },
  );
});
