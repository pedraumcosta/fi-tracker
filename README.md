# Finance Tracker — take-home task

A personal finance tracker built with TanStack Start, Drizzle (Postgres),
TanStack Query, Tailwind/shadcn UI and Paraglide i18n, with a Python
(FastAPI) service for monthly category budgets.

**Your task is in [TASK.md](TASK.md).**

## About this submission

**In plain words:** a user can now set a monthly spending limit for a category, see how much is
spent and left, see clearly when they are over, and get one email when that happens. The free
plan allows three budgets; the fourth shows an upgrade prompt, because the ticket says budgets
should drive Pro upgrades.

**How:** [TASK.md](TASK.md) is done with the new behaviour in a Python service (FastAPI, in
`services/budgets/`) behind the existing app, because the brief asked for Python instead of
Node.js. The existing app stays the only thing the browser talks to.

- All 8 acceptance criteria are met, and each has an end-to-end test
  (`tests/e2e/budgets.spec.ts`).
- `pnpm run check` runs 330 unit tests, 188 Python tests and 174 end-to-end tests; CI runs the
  same command on every push.
- 13 problems in the existing code were fixed on the way, each in its own commit with a test:
  7 product defects (in 3 of them one user could reach another user's data), 4 flaky tests,
  1 container that could not store files, and 1 pair of stale references in the agent guidance.
- What is **not** done or not verified is written down: see "Known limitations" and "Not
  verified" in the notes. Three need a product decision before a launch: user time zones, mixed
  currencies, and what happens to an alert whose email could not be sent.

What to read, in this order:

| # | File | What it is |
|---|---|---|
| 1 | [docs/budgets/notes.md](docs/budgets/notes.md) | What was built, the design decisions, the known limits, what was verified and how, the existing defects fixed, the lessons |
| 2 | [docs/adr/](docs/adr/) | Five decisions with their alternatives: the Python service, alert delivery, the database, what "spent" means, real Postgres |
| 3 | [docs/budgets/demo.md](docs/budgets/demo.md) | The demo script: a five-minute path and the full walk through every criterion |
| 4 | [AGENTS.md](AGENTS.md) and [docs/agent-harness.md](docs/agent-harness.md) | How coding agents are steered in this repository, and what that set-up was compared with |
| 5 | [docs/budgets/research.md](docs/budgets/research.md) and [docs/budgets/plan.md](docs/budgets/plan.md) | How the work was researched and planned before any code |

The commit history is meant to be read: each commit is one step, and its message says what
changed, why, and how it was checked.

## Getting started

Requirements:

- Node.js 22+ and pnpm 10 (`corepack enable` will pick up the pinned
  version). Use `pnpm`, not `npm`.
- [`uv`](https://docs.astral.sh/uv/) for the Python budgets service
  (`curl -LsSf https://astral.sh/uv/install.sh | sh`). It installs Python
  3.12 and the dependencies on first run.
- Docker, for a local Postgres 16 — or any Postgres you already have.

```bash
pnpm install
pnpm exec playwright install chromium   # for E2E tests
docker compose up -d db                 # Postgres on 127.0.0.1:54329
pnpm run dev                            # http://127.0.0.1:3000
```

`pnpm run dev` starts two processes: the Node app and the Python budgets
service (`services/budgets`, on port 8787). Both use the Postgres from
`docker-compose.yml`. No `.env` is needed for that default; to use another
Postgres set `DATABASE_URL`. See `.env.example` for optional settings (set
`AI_FAKE=1` if you don't want to configure an AI provider). If `uv` or
Postgres is missing, `dev` and `check` stop with a one-line message that
names the fix.

`pnpm run check` runs everything together: typecheck, lint and unit tests
for the Node app; lint, type check and tests for the Python service; and
the E2E tests, which run the built app and the budgets service against a
database created for the run and dropped afterwards.

Project conventions for coding agents start at [AGENTS.md](AGENTS.md), with area guides
beside the code (`src/`, `tests/e2e/`, `services/budgets/`); each has a `CLAUDE.md` that
imports it. Review rules are in [CODING_STANDARDS.md](CODING_STANDARDS.md), and the agent
set-up (hooks, skills, a reviewer) is in [.claude/](.claude/). The design of the budgets
feature is in [docs/budgets/plan.md](docs/budgets/plan.md) and [docs/adr/](docs/adr/).

To run the whole app in containers, in production mode (the Node app, the
budgets service and Postgres):

```bash
docker compose -f docker-compose.yml -f docker-compose.stack.yml up --build
```

The settings it needs are listed at the top of `docker-compose.stack.yml`.

For the budgets feature: [docs/budgets/demo.md](docs/budgets/demo.md) is the
demo script, and [docs/budgets/notes.md](docs/budgets/notes.md) lists the
design decisions, the known limitations and the existing defects found on
the way.

## How we'd like you to work

You're welcome — encouraged — to use AI coding agents. Treat the task as
you would a real feature in an unfamiliar codebase.

In the interview we'll ask you to:

- walk us through your workflow and your conversations with the agent(s);
- explain the design of your solution and how it fits the existing code;
- demo the feature running locally.

Please keep your agent session history and any agent configuration you
used so you can show them. Note that `.gitignore` excludes `.claude/`,
`.agents/`, `.mcp.json` etc. — remove those entries if you'd like to commit
your setup.
