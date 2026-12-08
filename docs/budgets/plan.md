# Plan: monthly category budgets

**Status: draft, under discussion.** Steps 1 and 2 are done; everything from step 3 on may still
change. Background and sources are in [research.md](research.md); the main architecture decision
is recorded in [ADR 0001](../adr/0001-python-budgets-service.md).

## Goal

Deliver `TASK.md` in full: a Budgets page, add/change/remove a monthly limit per category,
limit/spent/left with a clear over-budget state, parent categories including their subcategories,
spending only, monthly reset, one over-budget email per budget per month, and a free-plan cap of
three budgets. Existing functionality must keep working and budgets must be covered by the same
export and deletion rules as other user data.

Constraint from the recruiter: Python instead of Node.js. Applied as: all budget behaviour lives
in a Python service; the existing React UI gets the page; Node is a thin authenticated proxy.

## Architecture

```
Browser ─ session cookie ─> Node app (session, CSRF, request id)
                              └─ HTTP + short-lived signed token + x-request-id ─> Python budgets service (private)

One Postgres for both:
  dev / tests : Node exposes its embedded PGlite on a local socket
  production  : both connect with DATABASE_URL
```

- Drizzle stays the only migration tool. Python declares matching tables and a contract test
  checks them against the migrated schema.
- Python owns the rules: CRUD validation, spend calculation, plan cap, alert evaluation, email.
- Node keeps the data plumbing that has to run inside its own transactions: export, account
  deletion, category deletion.
- Over-budget check: Node notifies Python after transaction writes; a periodic sweep in Python
  covers anything missed. Both call one idempotent evaluator. Only the current month is evaluated.

## Data model

- `budgets`: `id`, `user_id`, `category_id`, `limit_minor` (integer, > 0), `created_at`,
  `updated_at`; unique on `(user_id, category_id)`.
- `budget_alerts`: `id`, `user_id`, `category_id`, `period` (`YYYY-MM`), `sent_at`; unique on
  `(user_id, category_id, period)`. No link to the budget row, so delete-and-recreate in the same
  month cannot send a second email.

## Rules

| Rule | Decision |
|---|---|
| Spent | Sum of absolute values of negative amounts in the category and all descendants, current UTC month |
| Left | `limit - spent`; negative means over |
| States | ok below 90%, warning from 90%, over above 100% |
| Reset | Computed from the transaction date; no job, no stored month |
| Plan cap | Free: 3 budgets (configurable). Pro: unlimited. Above the cap only creation is blocked |
| Email | Sent when spent first exceeds the limit in a month, to users with a verified email |
| Tenancy | Every query filters by user; another user's budget is indistinguishable from "not found" |

## Steps

Each step is one commit, confirmed before it is made.

1. **Baseline import.** Done.
2. **Research and plan docs.** This commit.
3. **Schema and compliance (TypeScript).** Tables and migration; budgets added to export, account
   deletion, category deletion and ownership checks; existing unit tests extended.
4. **Python service core.** `services/budgets/` with FastAPI, token auth, tenant-scoped queries,
   CRUD, status calculation, plan cap. Tests run against the repo's own migrations.
5. **Alerts and email (Python).** Evaluator, ledger, email providers (console, test, resend),
   sweep, test-only endpoints.
6. **Node integration.** PGlite socket, service client with token and request id, server
   functions, notification after transaction writes, environment validation.
7. **Budgets UI.** Page, navigation entry, translations, plan-cap message with upgrade link,
   degraded state when the service is unavailable.
8. **End-to-end tests and tooling.** Playwright starts both processes; budgets spec covers every
   acceptance criterion; `pnpm run check` also runs Python lint, type check and tests.
9. **Ship.** Dockerfile for the service, docker-compose with real Postgres, CI job, demo script.
10. **Stretch: MCP tools.** Read-only `list_budgets` and `get_budget_status` on the Python
    service with the same auth and tenant scoping. Built only after steps 1–9 are green.

## Acceptance criteria coverage

| Criterion | Step |
|---|---|
| Budgets page in navigation | 7 |
| Add, change limit, remove | 4, 7 |
| Limit, spent, left, over-budget state | 4, 7 |
| Parent includes subcategories | 4 |
| Only spending counts | 4 |
| Monthly reset | 4 |
| One email per budget per month | 5, 6 |
| Free 3 / Pro unlimited | 4, 7 |
| Existing functionality intact | every step runs the full check |
| Compliance (export, deletion) | 3 |

## Verification

- After every step: `pnpm run check`.
- Python alone: `uv run pytest` in `services/budgets/`.
- Demo: create a budget, add expenses past the limit, see the over-budget state and the email;
  hit the free cap, switch to Pro, add a fourth budget.
- Tracing: one request id visible in both the Node and the Python log line for a budget action.

## Open points

- Receipt-scanned transactions may be stored as positive amounts; verify and decide.
- Mixed-currency accounts are summed together, as on the dashboard.
- User timezones do not exist; months are UTC.
- The shared embedded database is proven in a spike, not yet under the full parallel test suite.
