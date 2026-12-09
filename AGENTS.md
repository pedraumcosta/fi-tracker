# Agent guide

A personal finance tracker: a TanStack Start app (React, Drizzle, Postgres) and a Python service
that owns monthly category budgets. Both use one Postgres database.

This file holds what is true for every task. Area rules live next to the code and load when you
work there. Keep it that way: see [Keeping these files useful](#keeping-these-files-useful).

## Read before you edit

| You are about to | Read first |
|---|---|
| Edit anything under `src/` | `src/AGENTS.md` |
| Write or fix an end-to-end test | `tests/e2e/AGENTS.md` |
| Edit anything under `services/budgets/` | `services/budgets/AGENTS.md` |
| Change how budgets behave | `docs/adr/` (decisions) and `GLOSSARY.md` (terms) |
| Review a diff | `CODING_STANDARDS.md` |

## Commands

Use `pnpm` for the Node app and `uv` for the Python service.

- **The gate: `pnpm run check`.** Run it before you say work is done. It runs, in order: a
  prerequisite check, the agent-docs check, typecheck, lint, unit tests, the Python checks, and
  the end-to-end tests. It needs `uv` and Postgres (`docker compose up -d db`) and names the fix
  if either is missing.
- Parts of the gate: `pnpm run typecheck`, `pnpm run lint`, `pnpm run test`, `pnpm run check:py`,
  `pnpm run test:e2e`.
- One unit test file: `pnpm exec vitest run tests/<file>.test.ts`.
- One end-to-end test: `pnpm exec playwright test tests/e2e/<file>.spec.ts -g "<name>"`.
- One Python test: from `services/budgets/`, `uv run pytest tests/<file>.py -k <name>`.
- Run the app: `pnpm run dev` (Node app on port 3000, budgets service on 8787). Stop it by port:
  `fuser -k 3000/tcp 8787/tcp`.
- The end-to-end run builds the app and starts both servers itself on those ports. Stop
  `pnpm run dev` first; do not start servers for it.

## Rules that hold everywhere

1. **Budget behaviour lives in the Python service**: limits, spent, states, the budget cap, alerts
   and the alert email. The Node app proxies to it (`docs/adr/0001`).
2. **Every query on a user's data filters by that user**, in the same statement.
3. **A bug fix starts with a test that fails.** Say in the commit message how it failed.
4. **Every user-facing feature has end-to-end tests**, written with the feature.
5. **A test that fails only sometimes has a cause. Find it.** Do not add a retry or a longer wait.
6. **Generated files are changed by their command**, never by hand:

   | File | Command |
   |---|---|
   | `src/routeTree.gen.ts` | `pnpm run build` |
   | `src/paraglide/` | `pnpm run i18n:compile`, after editing `messages/en.json` |
   | `drizzle/meta/` and new migrations | `pnpm exec drizzle-kit generate --name=<name>` |
   | `services/budgets/contract.json` | from `services/budgets/`: `uv run python -m budgets_service.contract` |
   | `pnpm-lock.yaml`, `services/budgets/uv.lock` | `pnpm install`, `uv lock` |

7. **Prefer a check to a rule.** When you find a mistake a tool could have caught, add the check
   (a lint rule, a guard test in `tests/`) and name it in `CODING_STANDARDS.md`.

## How to work here

- **Commits.** One logical change per commit. The message says what changed, why, and how it was
  checked, with the numbers. Add files by path. Commit and push only when asked.
- **Report what happened.** If a check failed or was not run, say so. A fix you have not seen
  fail and then pass is a guess; call it one.
- **Write decisions down where the next reader looks.** A decision that would surprise them: an
  ADR in `docs/adr/`. A term that was argued about: `GLOSSARY.md`. A limitation you accept or a
  defect you fix in existing code: `docs/budgets/notes.md`.

## Writing for human readers

Code comments, commit messages and documents are read by people who were not in the session.

- A comment says why the code is the way it is. It does not narrate the change, mention earlier
  attempts, or refer to a conversation.
- Use plain words and short sentences. Give a number with its unit and how it was measured.

## Procedures

Step-by-step procedures are skills. Claude Code loads them by itself; any other agent can read
the file.

| When | Read |
|---|---|
| The database schema changes | `.claude/skills/add-migration/SKILL.md` |
| The budgets service's errors or responses change | `.claude/skills/change-budgets-contract/SKILL.md` |
| An end-to-end test fails, always or sometimes | `.claude/skills/fix-e2e-failure/SKILL.md` |

## Keeping these files useful

- A line belongs here only if an agent would get the task wrong without it and could not learn it
  by reading the code. Commands that work as written in `package.json` do not need a copy.
- Rules for one area go in that area's `AGENTS.md`. A procedure with steps goes in a skill.
- Each `AGENTS.md` has a `CLAUDE.md` beside it that imports it, so every agent reads one text.
- `docs/agent-harness.md` explains each part of this set-up and what it was compared with.
- `scripts/check-agent-docs.mjs` (part of the gate) fails when one of these files names a path
  that does not exist, grows past its size limit, or loses its `CLAUDE.md`.
