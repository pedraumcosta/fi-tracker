# ADR 0001: Budgets live in a Python service behind the Node app

**Status:** accepted · **Date:** 2026-12-08

## Context

The codebase is a TypeScript application: TanStack Start server functions, Drizzle on Postgres
(embedded PGlite in development and tests), React UI. The assignment adds monthly category
budgets and comes with the instruction to use Python instead of Node.js.

The UI has to stay in React, because the feature is a page inside the existing app. The open
question is where the backend logic for budgets lives.

## Options considered

| Option | Summary | Outcome |
|---|---|---|
| A. Python service for budgets | New FastAPI service owns budget behaviour; Node proxies to it | Chosen |
| B. Rewrite the whole backend in Python | Port auth, imports, billing, receipts, compliance | Rejected: about 8k lines of unrelated change, high risk to existing features, hard to review |
| C. Implement in TypeScript | Follow the repo conventions only | Rejected: ignores the instruction |

## Decision

Budget behaviour is implemented in a Python service (`services/budgets/`). The Node app remains
the only public entry point.

1. **Request path.** The browser calls a TanStack server function. Node validates the session as
   today, then calls the Python service with a short-lived signed token carrying the user id, and
   forwards the request id. The Python service is not exposed publicly and does not read cookies.
2. **Schema ownership.** Drizzle remains the only migration tool. The budgets tables are added to
   `src/db/schema.ts`. The Python service declares matching table definitions and a contract test
   fails if they drift from the migrated schema.
3. **Split of responsibilities.** Python owns the rules: validation, spend calculation, plan cap,
   alert evaluation and the alert email. Node keeps the operations that must run inside its own
   existing transactions: data export, account deletion and category deletion.
4. **Shared database.** In production both processes connect with `DATABASE_URL`. In development
   and tests, Node exposes its embedded PGlite on a local socket so the zero-configuration setup
   and hermetic test runs are preserved. Details in
   [ADR 0003](0003-shared-database-in-dev-and-tests.md).
5. **Alert trigger.** Event-driven, no timer: Node notifies the service after transaction writes,
   and the service also evaluates when a budget is created or its limit changes. Both run the same
   idempotent evaluator. Reads never send email. Details in
   [ADR 0002](0002-over-budget-alert-delivery.md).

## Why this shape

- **Session handling stays in one place.** Decoding the app's sealed session cookie in Python
  would duplicate security-critical code and require CORS and CSRF handling in a second service.
- **One migration tool per database.** Two tools writing to one schema is a common source of
  drift. Node also has to delete and export budget rows inside its own transactions, so it needs
  the table definitions anyway.
- **The seam is small and explicit.** Five HTTP endpoints and one token format. If more backend
  work moves to Python later, the same path is reused.

## Consequences

- Two processes to run locally and in CI. `pnpm run dev` and the Playwright config start both.
- Reviewers need Python tooling (`uv`) in addition to Node.
- A budget request makes one extra network hop. The Budgets page shows a degraded state if the
  service is unavailable; the rest of the app is unaffected.
- The alert email is sent from Python, so the email provider settings are read by both processes.
- Table definitions exist twice (Drizzle and Python); the contract test is what keeps them equal.

## Evidence

A spike confirmed that Python can share the embedded database: with
`@electric-sql/pglite-socket@0.2.7` (matching the repo's PGlite 0.5.4), eight concurrent `psycopg`
transactions ran against a PGlite instance while in-process Node queries continued and saw the
committed rows. Behaviour under the full parallel Playwright suite is still to be confirmed.
