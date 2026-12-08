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
Browser ─ session cookie ─> Node app (TanStack server fn: session, CSRF, request id)
                              └─ HTTP + 60s HS256 token {sub: userId} + x-request-id ─> Python budgets service (FastAPI, private)

One Postgres for both:
  dev / tests : Node exposes its embedded PGlite on a local socket (PGLITE_SOCKET_PORT)
  production  : both connect with DATABASE_URL
```

- Drizzle stays the only migration tool. Python declares matching SQLAlchemy Core tables and a
  contract test checks them against the migrated schema.
- Python owns the rules: CRUD validation, spend calculation, plan cap, alert evaluation, email.
- Node keeps the data plumbing that has to run inside its own transactions: export, account
  deletion, category deletion.

### Over-budget check: event-driven, no timer

There is no periodic sweep, and reading budgets never sends anything. One idempotent evaluator,
`evaluate_user(user_id)`, is called:

1. by Node after every committed transaction write (create, update, import, receipt save,
   recategorize, category reassignment), through `POST /internal/alerts/evaluate`;
2. by the service itself after a budget is created or its limit is changed.

The evaluator looks at the user's whole current month, so if one notification is lost (service
restart, network error), the user's next transaction or budget change sends the email. The
trade-off: if a notification is lost and the user makes no further change that month, the email
is not sent. Failed notifications are logged with the request id so the gap is visible.

Only the current month is evaluated, so back-dated transactions never send an email.

## Data model

Migration `drizzle/0004_*.sql`, generated with `pnpm run db:generate`.

- `budgets`: `id`, `user_id` → users, `category_id` → categories, `limit_minor` (integer, > 0),
  `created_at`, `updated_at`; unique on `(user_id, category_id)`.
- `budget_alerts`: `id`, `user_id` → users, `category_id` (no foreign key), `period` (`YYYY-MM`),
  `sent_at`; unique on `(user_id, category_id, period)`. No link to the budget row, so
  delete-and-recreate in the same month cannot send a second email.

## Rules

| Rule | Decision |
|---|---|
| Spent | Sum of absolute values of negative amounts in the category and all descendants, current UTC month |
| Left | `limit - spent`; negative means over |
| States | `ok` below 90%, `warning` from 90%, `over` above 100% |
| Reset | Computed from the transaction date; no job, no stored month |
| Plan cap | Free: 3 budgets (`BILLING_FREE_MAX_BUDGETS`). Pro: unlimited. Above the cap only creation is blocked; nothing is deleted on downgrade |
| Email | Sent when spent first exceeds the limit in a month, only to a verified address |
| Tenancy | Every query filters by user; another user's budget is indistinguishable from "not found" |

**Verified email adds no scope.** The app already verifies addresses: registration sends a
verification link, `users.email_verified_at` records it, and `isEmailVerified` in
`src/server/session.ts` already gates AI spend. The alert only checks that column. Users without
a verified address still see the over-budget state on the page; the ledger row is not written for
them, so the email goes out once they verify, if the budget is still over that month.

## Steps

Each step is one commit, confirmed before it is made. Every step ends with `pnpm run check`.

### 1. Baseline import — done (`750f22a`)

Unmodified copy of the take-home.

### 2. Research and plan docs — done (`c567d12`)

`docs/budgets/research.md`, this plan, `docs/adr/0001-python-budgets-service.md`; `.claude/` no
longer ignored so the agent setup can be shown.

### 3. Fix: receipt-scanned transactions are stored as income

Confirmed by reading the code. `saveReceiptAndLink` in `src/server/receipts.functions.ts` inserts
the new transaction with `amount_minor: data.totalMinor`, a positive number, while the same screen
searches for a matching existing transaction with `amountMinor: -editedTotal`
(`src/routes/_authed/receipts/scan.tsx`). A scanned receipt therefore counts as income on the
dashboard and would never count toward a budget.

- Insert `-data.totalMinor`; keep `source_ref` built from the positive total so existing dedup
  keys stay stable.
- Regression test: a receipt saved as a new transaction is an expense.
- Existing rows: a data migration negates `source = 'receipt' AND amount_minor > 0`. The
  repository itself ships no receipt data (no seed rows, no database files), so this matters only
  for databases that already ran the app; the migration is a no-op on a fresh one.
- Migration test: a positive receipt row becomes negative; manual, imported and already-negative
  rows are untouched.
- Kept as its own commit so the fix is reviewable separately from the feature.

### 4. Schema and compliance (TypeScript)

- `src/db/schema.ts`: `budgets`, `budget_alerts`; generated migration.
- `src/server/compliance.server.ts`: budgets and alerts added to `collectUserExport`,
  `buildExportZip` (`budgets.csv` and `export.json`) and `hardDeleteUser` (before categories).
- `src/server/categories.functions.ts` `deleteCategory`: remove budgets of deleted categories.
- `src/server/ownership.server.ts`: `budget` added to `OWNED_TABLES`.
- Tests extended: `tests/compliance.test.ts`, `tests/authorization.test.ts`,
  `tests/db-migrate.test.ts`.

### 5. Python service core

New `services/budgets/`: uv, FastAPI, SQLAlchemy Core + psycopg, pydantic-settings, structlog;
ruff, mypy, pytest.

- `auth.py`: verifies the short-lived token; rejects missing, expired or wrongly signed tokens.
- `repo.py`: tenant-scoped queries, including the recursive category rollup.
- `service.py`: validation, status calculation, plan cap.
- `api.py`: `GET /budgets`, `POST /budgets`, `PATCH /budgets/{id}`, `DELETE /budgets/{id}`,
  `GET /health`.
- Status per budget: limit, spent, remaining, percent, state.
- Plan read from `subscriptions` with the same entitled statuses as `billing.server.ts`
  (`active`, `trialing`, `past_due`).
- Tests run over a real Postgres connection: a pytest fixture starts
  `scripts/pglite-server.mjs` (in-memory PGlite with the repo's migrations, free port).
- Cases: rollup across three levels, income and refunds ignored, month boundary, uncategorized
  spending ignored, cap at 3 and lifted on Pro, duplicate category rejected, cross-tenant access
  returns 404, invalid limits rejected, schema contract test.

### 6. Alerts and email (Python)

- `alerts.py`: `evaluate_user`; ledger insert with `ON CONFLICT DO NOTHING RETURNING`; email sent
  only when a row was inserted.
- `email.py`: console, test and resend providers with the same environment variable names as
  `src/server/email.ts`.
- `POST /internal/alerts/evaluate`; evaluation also runs after a budget is created or its limit
  changes. `GET /budgets` has no side effects.
- Test-only `GET /test/emails`, enabled only with `TEST_MODE=1`.
- Cases: one email per budget per month, two concurrent evaluations send one email, raising then
  exceeding the limit again sends none, delete-and-recreate sends none, a new month sends again,
  unverified address sends none and sends after verification, back-dated transaction sends none,
  parent and child budgets each send their own.

### 7. Node integration

- `src/db/index.ts`: start `PGLiteSocketServer` when `PGLITE_SOCKET_PORT` is set
  (`@electric-sql/pglite-socket@0.2.7`).
- `src/server/budgets-client.server.ts`: token minting, request-id header, timeout, error mapping.
- `src/server/budgets.functions.ts`: server functions following the `AGENTS.md` pattern.
- `notifyBudgetsChanged(userId)` after committed writes in `transactions.functions.ts`,
  `imports.functions.ts`, `receipts.functions.ts`, `categorization.functions.ts`,
  `categories.functions.ts`. Not awaited by the user's request; failures are logged.
- `src/server/env.ts`, `.env.example`: `BUDGETS_SERVICE_URL`, `BUDGETS_SERVICE_SECRET`,
  `BILLING_FREE_MAX_BUDGETS`; production refuses to boot without the secret, like
  `SESSION_SECRET`.
- Unit tests: token contents and expiry, error mapping, environment validation.

### 8. Budgets UI

- `src/routes/_authed/budgets.tsx`, modelled on `categories.tsx`: TanStack Query, add and edit
  dialogs, delete confirmation, money handled with `formatMoney` and `parseAmountToMinor` from
  `src/lib/money.ts`.
- Progress bar per budget with `ok`, `warning` and `over` styling and text, not colour alone.
- Empty state; free-plan counter ("2 of 3") and an upgrade link to `/billing` when the cap is hit.
- Degraded state when the service is unavailable.
- `src/components/sidebar.tsx` navigation entry; strings in `messages/en.json`; budgets line in
  the entitlements list on `billing.tsx`.

### 9. End-to-end tests and tooling

- `playwright.config.ts`: `webServer` starts the Python service and the app.
- `tests/e2e/budgets.spec.ts`: add, edit, remove; parent rollup; income ignored; warning and
  over-budget display; exactly one email after two overspending transactions; free cap at 3,
  then a fourth after `/test-set-plan`; deleting a category removes its budget; export contains
  budgets; a scanned receipt counts toward a budget.
- `package.json`: `dev` runs both processes; `check` also runs ruff, mypy and pytest.
- `README.md`, `AGENTS.md`, `CLAUDE.md`: Python requirements and commands.

### 10. Ship

- `services/budgets/Dockerfile`; `docker-compose.yml` with app, budgets service and Postgres.
- Python job in `.github/workflows/ci.yml`.
- `docs/budgets/demo.md`: the demo script for the interview.

### 11. Stretch: MCP tools

Read-only `list_budgets` and `get_budget_status` on the Python service (official `mcp` SDK,
streamable HTTP), with the same token auth and tenant scoping, tests, and a short section in the
ADR. Built only after steps 1–10 are green.

## Acceptance criteria coverage

| Criterion | Step |
|---|---|
| Budgets page in navigation | 8 |
| Add, change limit, remove | 5, 8 |
| Limit, spent, left, over-budget state | 5, 8 |
| Parent includes subcategories | 5 |
| Only spending counts | 3, 5 |
| Monthly reset | 5 |
| One email per budget per month | 6, 7 |
| Free 3 / Pro unlimited | 5, 8 |
| Existing functionality intact | every step runs the full check |
| Compliance (export, deletion) | 4 |

## Verification

- After every step: `pnpm run check`.
- Python alone: `uv run pytest` in `services/budgets/`.
- Demo: create a budget, add expenses past the limit, see the warning then the over-budget state
  and the email in the console; hit the free cap, switch to Pro, add a fourth budget.
- Container path: `docker compose up` against real Postgres; health endpoints green.
- Tracing: one request id visible in both the Node and the Python log line for a budget action.

## Open points

- Mixed-currency accounts are summed together, as on the dashboard.
- User timezones do not exist; months are UTC.
- The shared embedded database is proven in a spike, not yet under the full parallel test suite.
- The baseline `pnpm run check` on the untouched copy has not completed yet.
