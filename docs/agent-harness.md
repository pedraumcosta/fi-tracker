# The agent harness

The files that steer a coding agent in this repository, why each exists, and what they were
compared with. Read on 2026-12-09; the repositories below change, so the figures are a snapshot.

## What is here

| Part | Files | What it is for |
|---|---|---|
| Root guide | `AGENTS.md` | What is true for every task: the gate, the commands, seven rules, where to read next |
| Area guides | `src/AGENTS.md`, `tests/e2e/AGENTS.md`, `services/budgets/AGENTS.md` | Rules for one area, read when working there |
| Claude Code pointers | a `CLAUDE.md` beside each `AGENTS.md` | One line, `@AGENTS.md`, so every agent reads the same text |
| Review rules | `CODING_STANDARDS.md` | Judgement rules, read when reviewing a diff |
| Procedures | `.claude/skills/*/SKILL.md` | Steps for a migration, a contract change, a failing end-to-end test |
| Reviewer | `.claude/agents/reviewer.md` | A read-only subagent that reviews a diff against the standards |
| Hooks | `.claude/settings.json`, `scripts/agent-hooks/` | Refuse edits to generated files and four commands; lint each edited file |
| Permissions | `.claude/settings.json` | Routine commands run without a prompt; a push asks; `.env` files are not read |
| Guards | `tests/tenant-scope.test.ts`, `tests/alert-triggers.test.ts`, `tests/e2e-conventions.test.ts`, the contract tests, the lint rule for hook dependencies | Rules a tool can decide, enforced for people and agents alike |
| Check on the above | `scripts/check-agent-docs.mjs`, `tests/agent-hooks.test.ts` | The guidance names only paths that exist and stays short; the hooks block what they should and nothing else |

## The principles behind it

1. **A check beats a rule.** A rule in a document is followed most of the time. Every rule that
   a tool can decide became a lint rule, a guard test or a hook, and left the documents.
2. **Short and always true at the top; detail where the work is.** The root guide is under 100 lines.
   Area rules load when an agent works in that area, and procedures load when their trigger fits.
3. **One text for every agent.** `AGENTS.md` is the source; `CLAUDE.md` imports it.
4. **Implementation and review are different jobs.** The implementing agent carries the most
   context, so it gets the fewest rules. The reviewer gets a diff and the standards.
5. **Instructions are tested like code.** A stale path, a file past its size limit or a hook that
   blocks the wrong thing fails `pnpm run check`.

## Compared with other repositories

Personal-finance applications first, then projects known for careful agent guidance.

| Repository | Agent files | What was taken from it |
|---|---|---|
| actualbudget/actual | `AGENTS.md` (605 lines), `CLAUDE.md` of two imports, hooks as scripts in `scripts/agent-hooks/`, six skills | Hooks as tested scripts in the repository; `CLAUDE.md` as an import. Not its length |
| we-promise/sure | `AGENTS.md` (45 lines), `CLAUDE.md` of one import, task guides in `docs/llm-guides/` | A thin root guide that routes to task guides; a tenancy rule in one line |
| maybe-finance/maybe | `CLAUDE.md` (272 lines), nine Cursor rules | A numbered gate before a change is done. Its duplicated content is what to avoid |
| firefly-iii/firefly-iii | `agents.md` (15 lines), a contribution policy | Nothing structural |
| TanStack/router | `AGENTS.md` (41 lines) and 13 nested `AGENTS.md` files | Nested guides per area; "never edit a generated file" stated outright; a bug fix starts with a failing test |
| biomejs/biome | `AGENTS.md` (87 lines), skills, evaluations | Review by a fresh subagent that is told the scope and the intent, and not what the author suspects |
| astral-sh/ruff | `AGENTS.md` (248 lines), `CLAUDE.md` of one import | A "writing for human readers" section: no session history in comments or messages |
| microsoft/playwright | `AGENTS.md` (195 lines), eight skills | Never push without being asked; test rules stated as short principles |
| vercel/next.js | `AGENTS.md` (533 lines), about 25 skills | A skills index in the root guide; one-line rules stay in the guide, procedures become skills |

Two facts from the tools' own documentation shaped the layout:

- Claude Code reads `CLAUDE.md`, and reads `AGENTS.md` by itself only when no `CLAUDE.md` exists.
  A `CLAUDE.md` containing `@AGENTS.md` is the documented way to share one file.
- Its documentation asks for under 200 lines per file and says a rule that must hold every time
  "belongs in a hook".

## Deliberately left out

| Not done | Why |
|---|---|
| A hook that runs checks when the agent stops | It would add seconds to every turn, including questions. The per-file lint hook and the gate cover it |
| Path-scoped rules in `.claude/rules/` | Only Claude Code reads them. Nested `AGENTS.md` files do the same job for every agent |
| Cursor, Copilot and Gemini pointer files | Those tools read `AGENTS.md`. A pointer file per tool is one more thing to keep true |
| A block on `git push` | The owner sometimes asks for a push. The setting asks for confirmation each time |
| Command hooks that parse shell fully | The command guard removes quoted text and heredocs, then matches where a command starts. It catches habits, not a determined workaround, and says so in its source |

## Known limits

- Hooks, skills, the reviewer and the permission rules work in Claude Code only. Other agents get
  the guides, the standards and every guard that runs in `pnpm run check`.
- The tenant-scope guard accepts any written reason. Whether the reason is true is a review rule.
- Nothing measures whether an agent follows the guides better than before. The evidence is
  indirect: each rule traces to a defect in this repository, and each check was seen to fail on
  the mistake it is meant to catch.
