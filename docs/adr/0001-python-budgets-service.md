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
4. **Shared database.** Both processes connect to the same real Postgres in every environment
   where the budgets service runs: production, development, end-to-end tests and CI. Details in
   [ADR 0005](0005-real-postgres-for-the-budgets-service.md), which replaced the earlier idea of
   sharing the app's embedded PGlite over a socket
   ([ADR 0003](0003-shared-database-in-dev-and-tests.md)).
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
- Reviewers need Python tooling (`uv`) and a Postgres (Docker by default) in addition to Node.
- A budget request makes one extra network hop. The Budgets page shows a degraded state if the
  service is unavailable; the rest of the app is unaffected.
- The alert email is sent from Python, so the email provider settings are read by both processes.
- Table definitions exist twice (Drizzle and Python); the contract test is what keeps them equal.

## Evidence

An early spike suggested Python could share the app's embedded PGlite through a socket. Two
later spikes showed that this is not safe when Node and Python use the database at the same
time, and that all 151 existing end-to-end tests pass on a real Postgres 16. The findings and
the resulting decision are in [ADR 0005](0005-real-postgres-for-the-budgets-service.md).

## The HTTP contract is pinned

Added after an architecture review. The table schema and the token format were pinned across
the two languages from the start (a contract test and a shared test vector). The HTTP contract
was not: error codes, response fields and the limit bound were copied by hand, and a missed
error code reached the user as "service unavailable".

The service now writes its contract to `services/budgets/contract.json`, generated from its own
code: the error codes, the response and request fields, the limit bound, the budget states and
plans, and an example response. A Python test fails when the file is out of date. A Node test
holds the Node app to the same file: its code list, its bound, the fields its response schemas
read, and parsing of the example. The Node app validates every response against those schemas;
a response that does not match is treated as "service unavailable" and logged, never shown
half-filled. The Budgets page keeps one message per error code in a table the type checker
requires to be complete.

## MCP tools

Added last, after the ticket itself was complete.

**What.** The budgets service serves two read-only MCP tools over streamable HTTP at `/mcp`:
`list_budgets` and `get_budget_status` (by category name). They call the same functions as the
HTTP API, so an MCP client sees what the Budgets page shows. There is no write tool, and the
tools never send email.

**Where.** In the Python service, with the official `mcp` SDK (version 2), and not on the Node
app's existing `/mcp` route: that route is a scaffold with no authentication, and budget
behaviour lives in Python.

**Authentication.** An MCP client has no browser session, so it cannot get the 60-second token
the Node app mints per request. A second kind of token is minted by tooling
(`pnpm run mcp:token --email …`):

| | Service token | MCP token |
|---|---|---|
| Minted by | the Node app, per request | a command, by someone who holds the secret and the database |
| Audience | `budgets-service` | `budgets-mcp` |
| Accepted by | the HTTP API only | `/mcp` only |
| Allows | everything the user can do | reading budgets (`budgets:read`) |
| Lifetime | 60 seconds | 8 hours by default, 24 at most |

The user id comes only from the verified token, the same rule as the HTTP API. The SDK's bearer
middleware rejects a request without a valid token before any tool runs. The transport is
stateless (one JSON answer per request), so the service keeps no MCP sessions.

**This is not production authentication.** The token cannot be revoked before it expires and
is signed with the service secret. Per-user access (OAuth, or revocable access tokens a user
creates in Settings) is a feature of its own. For that reason the endpoint is **not mounted in
production** (`Settings.mcp_enabled`).

**Evidence.** Tests cover the two tools against the HTTP API's answers, tenancy with
interleaved users, every way a token can be unacceptable, both directions of "the wrong kind of
token", no email and no ledger row from a read, and the production switch. The SDK's own client
listed and called both tools against the running dev service.
