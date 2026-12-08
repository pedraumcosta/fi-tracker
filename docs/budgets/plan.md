# Plan: monthly category budgets

**Status: reviewed.** Steps 1 and 2 are done. The design questions raised in review are answered
and recorded here, in the ADRs and in `GLOSSARY.md`; implementation starts at step 3. Background and sources are in [research.md](research.md). Decisions are recorded in
`docs/adr/`:

- [0001](../adr/0001-python-budgets-service.md) Python budgets service behind the Node app
- [0002](../adr/0002-over-budget-alert-delivery.md) Over-budget alert delivery
- [0003](../adr/0003-shared-database-in-dev-and-tests.md) Shared database in development and tests
  (superseded by 0005)
- [0004](../adr/0004-budget-semantics.md) Budget semantics
- [0005](../adr/0005-real-postgres-for-the-budgets-service.md) Real Postgres for the budgets service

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

One real Postgres for both, in every environment where the budgets service runs:
  production            : DATABASE_URL
  development           : DATABASE_URL, Postgres 16 from docker-compose by default
  end-to-end tests      : a fresh database per run, passed as TEST_DATABASE_URL
  Python tests          : their own fresh database on the same server
  Node unit tests       : unchanged, in-memory PGlite (no budgets service involved)
```

- Drizzle stays the only migration tool. Python declares matching SQLAlchemy Core tables and a
  contract test checks them against the migrated schema.
- Python owns the rules: CRUD validation, spend calculation, plan cap, alert evaluation, email.
- Node keeps the data plumbing that has to run inside its own transactions: export, account
  deletion, category deletion.

## Over-budget email

### When it is checked: event-driven, no timer

There is no periodic sweep, and reading budgets never sends anything. One idempotent evaluator,
`evaluate_user(user_id)`, is called:

1. by Node after every committed write that can move spending, through
   `POST /internal/alerts/evaluate`:
   - transaction create and update;
   - CSV import confirm;
   - receipt save;
   - the recategorization writes;
   - category parent change, and category delete with reassignment;
2. by the service itself after a budget is created or its limit is changed.

Only the current month is evaluated, so back-dated transactions never send an email.

### How "at most one per budget per month" is guaranteed

For each budget whose spent amount is above its limit, the evaluator runs one database
transaction:

1. Insert the ledger row for `(user, category, month)` with `ON CONFLICT DO NOTHING RETURNING`.
2. If no row came back, an alert already exists for this month: stop, send nothing.
3. If a row came back, send the email.
4. If the send succeeds, commit. The ledger row is now permanent.
5. If the send fails, roll back. The ledger row disappears, so the next evaluation tries again.

Consequences, stated plainly:

- **No retry timer is needed.** A failed send is retried by the user's next transaction or budget
  change, because the ledger row was never committed.
- **Concurrent evaluations cannot both send.** The second insert waits on the unique key until the
  first transaction commits or rolls back, then either sees the conflict or takes over.
- **A duplicate is possible in one rare case:** the email is sent but the commit then fails. To
  cover it, the ledger key is also passed to the email provider as an idempotency key where the
  provider supports one.
- **An email can be missed in one case:** the notification from Node is lost or the send fails,
  and the user makes no further transaction or budget change that month. Failures are logged with
  the request id so the gap is visible.
- The database transaction stays open during the send, so the send has a short timeout.

### Who receives it and what it says

- Sent only to a verified address. This adds no scope: the app already verifies addresses and
  stores `users.email_verified_at` (`isEmailVerified` in `src/server/session.ts`).
- For a user without a verified address no ledger row is written. Verifying is not itself a
  trigger: the email goes out at their next transaction or budget change, if the budget is still
  over that month.
- Content: category name, limit, amount spent, and a link to the Budgets page.

## Data model

Migration `drizzle/0004_*.sql`, generated with `pnpm run db:generate`.

- `budgets`: `id`, `user_id` → users, `category_id` → categories, `limit_minor` (integer, > 0),
  `created_at`, `updated_at`; unique on `(user_id, category_id)`.
- `budget_alerts`: `id`, `user_id` → users, `category_id` → categories, `month` (`YYYY-MM`),
  `spent_minor`, `limit_minor` (the values at the time of the alert), `sent_at`; unique on
  `(user_id, category_id, month)`. Keyed by category, not by budget row, so delete-and-recreate
  in the same month cannot send a second email.

## Rules

| Rule | Decision |
|---|---|
| Spent | Sum of absolute values of negative amounts in the category and all descendants, current UTC month |
| Month range | Half-open: from the first day inclusive to the first day of the next month exclusive |
| Left | `limit - spent`; negative means over |
| States | `ok` below 90%; `near_limit` from 90% up to and including 100%; `over` only when spent is greater than the limit |
| Receipt items | Only the transaction's own category counts; categories on receipt items do not |
| Deleting a budgeted category | The budget and its alerts are deleted with the category, even when transactions are reassigned; the limit is never moved to another category |
| Parent and child | Both may have a budget; each is counted independently |
| Reset | Computed from the transaction date; no job, no stored month |
| Budget cap | Free: 3 budgets (`BILLING_FREE_MAX_BUDGETS`). Pro: unlimited. Above the cap only creation is blocked |
| Downgrade | A Pro user with more than 3 budgets who moves to Free keeps all of them: they still show, can be edited and removed, and still send alerts. Creating is blocked until the count is below 3 (with five budgets, three must be removed before one can be added) |
| Cap enforcement | Atomic: lock the user row, count, insert, in one transaction, so parallel requests cannot exceed the cap |
| Tenancy | Every query filters by user; another user's budget is indistinguishable from "not found" |
| Eligible categories | Any of the user's categories can be budgeted, including ones like Transfers or income categories; there is no special treatment |

## Steps

Each step is one commit. Working protocol for every step:

1. implement the step;
2. run `pnpm run check`;
3. stop and present what changed, the check result and the proposed commit message;
4. commit, and start the next step, only after the go-ahead.

### 1. Baseline import — done (`750f22a`)

Unmodified copy of the take-home.

### 2. Research and plan docs — done (`c567d12` and follow-ups)

`docs/budgets/research.md`, this plan, `docs/adr/0001-python-budgets-service.md`; `.claude/` no
longer ignored so the agent setup can be shown.

### 3. Fix: transaction dates are shown a day early west of UTC — done (`253b7d3`)

Found by the baseline run. On the untouched copy, 149 of 150 end-to-end tests pass on a machine
set to UTC−3; `tests/e2e/transactions-list.spec.ts` ("table displays transactions with correct
columns") fails because a transaction dated 2025-01-15 is displayed as "Jan 14, 2025".

Cause: `formatTxDate` in `src/routes/_authed/transactions.tsx` parses the stored calendar date as
UTC midnight (`new Date(iso + "Z")`) and then formats it in the browser's local time zone. Any
user west of UTC sees every transaction one day early. The test passes on a UTC machine such as
CI, which is why it went unnoticed.

- Format with `timeZone: "UTC"` for both the date and the time part, so a calendar date is shown
  as stored.
- Check the other places that display a transaction date for the same pattern.
- Regression check: the existing test, plus Playwright configured with a non-UTC time zone
  (`timezoneId`) so the suite catches this class of bug on any machine.
- First of the fixes because every later step relies on `pnpm run check` being green locally.

### 4. Fix: receipt-scanned transactions are stored as income — done (`c0bf205`)

Confirmed by reading the code. `saveReceiptAndLink` in `src/server/receipts.functions.ts` inserts
the new transaction with `amount_minor: data.totalMinor`, a positive number, while the same screen
searches for a matching existing transaction with `amountMinor: -editedTotal`
(`src/routes/_authed/receipts/scan.tsx`). A scanned receipt therefore counts as income on the
dashboard and would never count toward a budget.

- Before changing anything, check the receipt viewer and the amount-matching code for sign
  assumptions.
- Insert `-Math.abs(data.totalMinor)`; keep `source_ref` built from the positive total so existing
  dedup keys stay stable.
- Data migration: negate rows with `source = 'receipt' AND amount_minor > 0`. The repository
  ships no receipt data, so this only affects databases that already ran the app and is a no-op
  on a fresh one.
- Tests: a receipt saved as a new transaction is an expense; the migration flips a positive
  receipt row and leaves manual, imported and already-negative rows untouched.

### 5. Fix: deleting a category is not scoped to its owner — done (`409931b`)

Confirmed by reading the code. In `deleteCategory` (`src/server/categories.functions.ts`) the
final deletes of categories and categorization rules, and the reset of receipt items, are not
filtered by user. A signed-in user can delete another user's category by id. The handler also
runs outside a transaction, so a failure midway leaves partial state.

- Ownership check up front; a foreign or unknown id returns "not found".
- Every statement scoped to the user; the whole operation in one transaction.
- Regression test: user B cannot delete user A's category, and nothing of A's changes.

### 6. Fix: two more places that are not scoped to the user — done (`a0a9abc`, flaky test fix `3a6887a`)

Same class of defect as step 5, confirmed in the code.

- `saveReceiptAndLink` (`src/server/receipts.functions.ts`) stores the category id of each receipt
  item as sent by the client, without checking it belongs to the user. Fix: accept only the
  user's own category ids; anything else is stored as no category.
- The dashboard flow chart (`getSpendingSankeyInternal` in `src/server/analytics.server.ts`) looks
  up parent categories by id without filtering by user. Fix: add the user filter.
- One regression test each: user B's category id on a receipt item is not stored; the flow chart
  never returns another user's category name.

### 7. Schema and compliance (TypeScript) — done (`0ae8644`)

- `src/db/schema.ts`: `budgets`, `budget_alerts`; generated migration.
- `src/server/compliance.server.ts`: budgets and alerts added to `collectUserExport`,
  `buildExportZip` (`budgets.csv` and `export.json`) and `hardDeleteUser` (before categories).
- `deleteCategory`: remove the budgets and alerts of deleted categories, inside the transaction
  added in step 5. This applies with and without reassignment; the limit is not moved to the
  target category.
- `src/server/ownership.server.ts`: `budget` added to `OWNED_TABLES`.
- `messages/en.json`: privacy text and account-deleted email mention budgets.
- Tests extended: `tests/compliance.test.ts` (seed helper and the "removes every row" list),
  `tests/authorization.test.ts`, `tests/db-migrate.test.ts`.

### 8. Python service core — done (`05e6ba2`)

New `services/budgets/`: Python 3.12 managed with uv; FastAPI; SQLAlchemy Core (query builder, no
ORM models) with psycopg 3; pydantic-settings; structlog; ruff, mypy in strict mode, pytest.
Core instead of the ORM keeps the recursive rollup and the ledger insert as plain, visible SQL.

- `auth.py`: verifies the short-lived token; rejects missing, expired or wrongly signed tokens.
- `repo.py`: tenant-scoped queries. One query for the user's categories, one for this month's
  expense totals per category.
- `service.py`: a pure `roll_up_spend` function that adds every descendant at any depth and is
  safe against cycles; validation; status calculation; atomic plan cap.
- `api.py`: `GET /budgets` (budgets with status, the month, plan usage), `POST /budgets`,
  `PATCH /budgets/{id}`, `DELETE /budgets/{id}`, `GET /health`.
- Errors carry a code (`budget_limit_reached` with the limit, `budget_exists`, `not_found`,
  `validation_error`) so the UI can localize them.
- Plan read from `subscriptions` with the same entitled statuses as `billing.server.ts`
  (`active`, `trialing`, `past_due`).
- The clock is injectable so month boundaries are testable.
- `docker-compose.yml` with a Postgres 16 service on a non-default local port. Introduced in this
  step because the Python tests need it.
- Tests run against real Postgres: a pytest fixture creates a fresh database for the session,
  applies the repo's SQL migrations from `drizzle/` in journal order, and drops the database
  afterwards. The server URL comes from an environment variable, defaulting to the compose
  service.
- Cases:
  - rollup across child and grandchild categories;
  - income and refunds ignored; uncategorized spending ignored;
  - first and last day of the month counted, first day of next month not;
  - spent equal to limit is `near_limit`, not `over`;
  - free cap at 3, Pro unlimited;
  - downgrade with five budgets: all five are listed with status, a limit can be changed, one can
    be removed, creating is rejected at five, four and three, and allowed at two;
  - a receipt transaction counts by its own category, not by its item categories;
  - a budget on a Transfers category counts negative transfers like any other spending;
  - two parallel creates at the cap produce exactly one budget;
  - duplicate category rejected;
  - cross-tenant read, update and delete return 404;
  - missing, zero and negative limits rejected;
  - schema contract test.

### 9. Alerts and email (Python) — done (`d1191e8`)

- `alerts.py`: `evaluate_user` with the transaction described under "Over-budget email".
- `email.py`: console, test and resend providers with the same environment variable names as
  `src/server/email.ts`; short send timeout; idempotency key on the resend provider.
- `POST /internal/alerts/evaluate`. `GET /budgets` has no side effects.
- Test-only `GET /test/emails`, enabled only with `TEST_MODE=1`.
- Cases:
  - one email per budget per month, and again the following month;
  - two concurrent evaluations send one email;
  - raising the limit and exceeding it again sends none;
  - delete-and-recreate in the same month sends none;
  - creating a budget that is already over, or lowering a limit below spent, sends one;
  - a failed send leaves no ledger row, and the next evaluation sends;
  - unverified address sends none; after verification the next evaluation sends;
  - a downgraded user's budgets above the cap still send alerts;
  - back-dated transaction sends none;
  - parent and child budgets each send their own;
  - the ledger row stores spent and limit at the time of the alert.

### 10. Node integration — done (`aca1dda`)

- `src/db/index.ts`: in test mode, use `TEST_DATABASE_URL` when it is set; otherwise in-memory
  PGlite as before. Test mode still never reads `DATABASE_URL`. Unit test for the selection.
- `src/server/budgets-client.server.ts`: token minting, request-id header, timeout, error mapping.
- `src/server/budgets.functions.ts`: server functions following the `AGENTS.md` pattern.
- `notifyBudgetsChanged(userId)` after committed writes at the sites listed under "Over-budget
  email". It catches and logs every error, so a failed notification can never fail the user's
  write.
- `src/server/billing.server.ts`: `maxBudgets` added to `Entitlements` for the billing page.
- `src/server/env.ts`, `.env.example`: `BUDGETS_SERVICE_URL`, `BUDGETS_SERVICE_SECRET`,
  `BILLING_FREE_MAX_BUDGETS`; production refuses to boot without the secret, like
  `SESSION_SECRET`.
- Unit tests: token contents and expiry, error mapping, environment validation, entitlements.

### 11. Budgets UI — done (`a13fa92`)

- `src/routes/_authed/budgets.tsx`, modelled on `categories.tsx`: TanStack Query, add and edit
  dialogs, delete confirmation, loading and empty states.
- Each row: category badge, limit, spent, left, a progress bar with `role="progressbar"`, and
  state shown as text as well as colour. Over budget shows a badge with the overshoot amount.
- Add dialog: category picker excludes categories that already have a budget; limit parsed with
  `parseAmountToMinor`; amounts shown with `formatMoney` (`src/lib/money.ts`).
- "N of 3 budgets" line; at the cap, an upgrade banner linking to `/billing`. Errors mapped by
  code, as `accounts.tsx` does for the account limit. Above the cap after a downgrade the line
  reads, for example, "5 of 3 budgets" and the banner explains that existing budgets keep working.
- The page shows the current budget month only, labelled (for example "December 2026"), with no
  browsing of earlier months. Amounts use the same fixed currency label as the dashboard.
- Category delete dialog (`categories.tsx`): one added sentence when the category, or one of its
  subcategories, has a budget, saying the budget will be removed too.
- The budgets query always refetches on mount, so no other page has to invalidate it.
- Degraded state when the service is unavailable.
- `src/components/sidebar.tsx` navigation entry; strings in `messages/en.json`.
- Billing page: budgets usage line, and budgets mentioned in the Free and Pro descriptions.

### 12. End-to-end tests and tooling — done (`8466aee`)

- `playwright.config.ts`: `webServer` runs a start script that creates a fresh database, starts
  the Python service and the app against it, and drops the database when the run ends.
- The existing 151 end-to-end tests now run on Postgres instead of PGlite (verified once in a
  spike; re-verified here, including repeated runs).
- `tests/e2e/budgets.spec.ts`:
  - navigation and empty state;
  - create, change limit, remove;
  - validation errors for missing, zero and negative limits;
  - spent and left update after a transaction; income does not reduce spent;
  - subcategory spending counts toward the parent budget;
  - a transaction dated last month is not counted;
  - near-limit and over-budget display;
  - exactly one email after two overspending transactions;
  - free user blocked at the fourth budget with the upgrade banner; allowed after
    `/test-set-plan`;
  - deleting a budgeted category shows the warning sentence and removes the budget, with and
    without reassignment;
  - a downgraded user with four budgets still sees and edits them and cannot add a fifth;
  - the data export contains budgets;
  - a scanned receipt counts toward a budget.
- `tests/e2e/sidebar.spec.ts`: Budgets entry.
- `package.json`: `dev` runs both processes; `check` also runs ruff, mypy and pytest.
- Python and Postgres are hard requirements: if `uv` is missing, or no Postgres is reachable,
  `dev` and `check` stop with a one-line message naming the fix (`uv` install command, or
  `docker compose up -d db`). The app is never started without the budgets service.
- `README.md`: Python requirements and commands.
- `AGENTS.md`, `CLAUDE.md`: self-verification wording and the identity check (see "Agent guidance
  and setup").

### 13. Ship and write-up — done (`705772d`)

- `services/budgets/Dockerfile`; `docker-compose.yml` with app, budgets service and Postgres.
- Python job in `.github/workflows/ci.yml`.
- `docs/budgets/demo.md`: the demo script for the interview.
- `docs/budgets/notes.md`: design decisions, known limitations, and existing issues found but
  deliberately not fixed (listed below).

### 14. MCP tools — done (`445112c`)

Read-only `list_budgets` and `get_budget_status` on the Python service (official `mcp` SDK,
streamable HTTP), with the same token auth and tenant scoping, tests, and a short section in the
ADR. Built in the Python service and not on the existing `/mcp` route, which has no
authentication.

An MCP client has no browser session, so it cannot get the 60-second token Node mints. For the
demo, a script mints a longer-lived, read-only token for one user. Tenant scoping stays real;
the token is accepted only by the MCP endpoint and only for reads. This is not production
authentication: per-user access tokens or OAuth would be a feature of its own, and the write-up
says so.

In scope, not optional: the schedule allows the full plan. It stays the last
step so that the ticket itself is complete and green before it starts.

## Agent guidance and setup

`CLAUDE.md` and `AGENTS.md` are identical today and describe only the TypeScript side. The README
asks candidates to keep their agent configuration and session history so they can be shown.

What changes, and when:

- **With step 8 (the Python service first exists)** — add a "Budgets service (Python)" section to
  both files:
  - where the code lives and how to run it (`uv`, not `pip`);
  - the boundary: budget behaviour goes in Python; Node only proxies, and keeps export, account
    deletion and category clean-up;
  - Drizzle is the only migration tool; the Python table definitions must match (contract test);
  - any new code that writes transactions must call the budget notification;
  - every Python query filters by user;
  - read `docs/adr/` and this plan before changing budgets.
- **With step 8** — remove the pointer to `todo.md`, a file that does not exist in the repo.
- **With step 8** — commit a `.claude/` directory with a project settings file that allows the
  routine commands (`pnpm`, `uv`, `git status`/`diff`/`log`), so the setup is reproducible.
  Machine-local settings stay ignored.
- **With step 12 (tooling wired)** — update the self-verification section: `pnpm run check` also
  runs Python lint, type check and tests. Add a check that the two files are still identical.

Left as they are, and noted in the write-up: the references to an "e2e writing skill" and
`playwright-cli`, which describe the original authors' setup.

Session history: the README asks to keep it for the interview, not to commit it. It stays outside
the repository; the commit history and `docs/` are the in-repo record of the workflow.

## Existing issue found but not fixed

Verified in the code and reported in the write-up.

- The `/mcp` template route accepts requests without authentication. It is a scaffold leftover
  that only adds to-do items; whether to remove it or put it behind authentication is a product
  decision, so it is reported and left alone.

## Acceptance criteria coverage

| Criterion | Step |
|---|---|
| Budgets page in navigation | 11 |
| Add, change limit, remove | 8, 11 |
| Limit, spent, left, over-budget state | 8, 11 |
| Parent includes subcategories | 8 |
| Only spending counts | 4, 8 |
| Monthly reset | 8 |
| One email per budget per month | 9, 10 |
| Free 3 / Pro unlimited | 8, 11 |
| Existing functionality intact | every step runs the full check; 3 to 6 fix existing defects |
| Compliance (export, deletion) | 7 |

## Verification

- After every step: `pnpm run check`.
- Python alone: `uv run pytest` in `services/budgets/`.
- Demo: create a budget on a parent category, add an expense in a subcategory past the limit, see
  the near-limit then the over-budget state and the email in the console; add another expense and
  see no second email; hit the free cap, switch to Pro, add a fourth budget; download the data
  export and find budgets in it.
- Container path: `docker compose up` against real Postgres; health endpoints green.
- Tracing: one request id visible in both the Node and the Python log line for a budget action.

## Known limitations

- Months are UTC; there are no per-user time zones.
- Mixed-currency accounts are summed together, as on the dashboard.
- No rollover.
- **Current month only.** The page cannot show earlier months. Limits are standing and no
  per-month history is kept, so a past month could only be shown against today's limit, which
  would be misleading.
- **One currency label.** Amounts are shown with the dashboard's fixed currency label, whatever
  the currencies of the user's accounts.
- **Receipt items are not split.** A scanned receipt counts toward the budget of the
  transaction's category (for example Groceries), not the categories of its items (for example
  Dairy & Eggs). A budget on a subcategory therefore misses spending that reached the app only
  as receipt items.
- **Alert email text is English only** and lives in the Python service. This departs from the
  repo rule that user-facing text goes through Paraglide; accepted because the app ships one
  language and the send must happen inside the Python transaction (ADR 0002).
- **Tracing stops at request-id correlation.** One request id flows from the browser request
  through Node into Python and appears in both structured log lines. OpenTelemetry is not built:
  it needs a collector and a viewer to be worth showing. Named as the next step in the write-up.
- **Email verification does not trigger an alert.** A user who verifies their address while a
  budget is over gets the alert at their next transaction or budget change that month.

## Open points

- Sharing the embedded database over a socket was tested and rejected (ADR 0005). On real
  Postgres the full check, with the per-run database script and the budgets service, passed
  three times in a row (step 12). Closed.
- Baseline on the untouched copy: typecheck, lint and 199 unit tests pass; end-to-end is 149 of
  150, with the one failure explained and fixed in step 3.
- The Playwright browser installer hangs while unpacking on this machine (Node 26; the repo
  targets Node 22). Worked around by unpacking by hand; cause not confirmed.
