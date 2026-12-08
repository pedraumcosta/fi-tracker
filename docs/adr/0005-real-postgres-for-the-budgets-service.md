# ADR 0005: The budgets service always runs against a real Postgres

**Status:** accepted · **Date:** 2026-12-08 · **Supersedes:** [ADR 0003](0003-shared-database-in-dev-and-tests.md)

## Situation

The Node app runs on Postgres in three shapes (`src/db/index.ts`):

- production: a real Postgres through `DATABASE_URL`;
- local development: PGlite, an embedded Postgres that runs inside the Node process;
- tests (`TEST_MODE=1`): PGlite in memory. Test mode ignores `DATABASE_URL` on purpose.

The Python budgets service (ADR 0001) must read and write the same database as the Node app.
ADR 0003 decided that, in development and tests, Node would expose its embedded PGlite on a local
socket (`@electric-sql/pglite-socket`) and Python would connect to it. That kept two properties:
no database to install, and a hermetic test run. ADR 0003 recorded one thing as unproven: how
the socket behaves when Node and Python use the database at the same time.

Before writing the service, that open point was tested with two spikes.

## Problem

### Finding 1: a Node write can end up inside a Python transaction, and be lost with it

Setup: one PGlite instance served over the socket; Node also querying it in-process, which is how
the app uses PGlite today.

1. Python opened a transaction over the socket and inserted a row.
2. While that transaction was open, Node inserted a row through the in-process API. The insert
   returned immediately and reported success.
3. Inside its transaction, Python could see Node's row.
4. Python rolled back.
5. The table was empty. Node's insert, which Node believed was committed, was gone.

The reverse also follows: had Python committed, a Node write that was meant to be part of a Node
transaction would have been committed early as part of Python's.

For this feature the exposure is real, not theoretical: ADR 0002 keeps a transaction open while
the alert email is sent, and the Node app keeps serving requests during that time.

### Finding 2: routing Node through the socket as well produces crossed queries

To remove the in-process path, the Node app was switched to talk to its own PGlite through the
socket with its normal Postgres driver (a pool of 10 connections), and the full end-to-end suite
was run once.

- 150 of 151 tests passed.
- One failed because creating a test user returned HTTP 500. The server log shows, within the
  same few milliseconds:
  - `bind message supplies 2 parameters, but prepared statement "" requires 5` on a query with
    two parameters;
  - a foreign-key violation on an insert whose parent row should already have existed.

So one connection's query was executed against a statement prepared by another connection.

This was observed once in one run. How often it happens was not measured; one occurrence of a
query running against the wrong statement is already disqualifying.

## Causes

What is established:

- **PGlite is a single-session database.** There is one Postgres backend, with one transaction
  state and one set of prepared statements. This is PGlite's documented design.
- **The in-process API and the socket server feed the same session.** Finding 1 shows it
  directly: a statement sent in-process ran inside the transaction opened over the socket.
- **The socket server multiplexes connections; it does not isolate them.** Its documentation
  says so: "PGlite is a single-connection database … not all use cases are guaranteed to work",
  and its type definitions describe the model as "queries are queued at the query level".

What is inferred from the evidence and from reading the package's code, not proven by a
dedicated test:

- **Finding 1.** The socket server's queue gives priority to the connection that holds an open
  transaction, which protects socket clients from each other. In-process callers do not go
  through that queue, so nothing holds them back.
- **Finding 2.** Postgres drivers send a parameterised query as several protocol messages
  (parse, bind, execute). With the queue working per message on a shared session, another
  connection's parse can land between one connection's parse and bind. The error text fits
  exactly: the unnamed statement had 5 parameters when a 2-parameter bind arrived. The
  foreign-key error at the same moment is consistent with a crossed statement, but its cause was
  not traced further.

Not the cause: the versions were matched as the package requires (`pglite-socket` 0.2.7 against
PGlite 0.5.4). A newer release was not tried, because it requires upgrading PGlite itself, which
the existing app depends on.

## Options considered

| Option | Summary | Outcome |
|---|---|---|
| A. Real Postgres wherever the budgets service runs | Development, end-to-end tests, Python tests and CI use Postgres 16 | Chosen |
| B. Keep the socket; Python never holds a transaction open | Single-statement writes only; compensate instead of rolling back | Rejected: redesigns the budget cap and weakens the "one email" guarantee (ADR 0002) to suit a development-only database, and does not address Finding 2 |
| C. Keep the socket; route Node through it too | One queue for everybody | Rejected: this is the configuration that produced Finding 2 |
| D. Upgrade PGlite and the socket package | Hope a newer release isolates connections | Rejected: PGlite remains single-session by design, and the upgrade touches the existing app |

## Decision

1. **The budgets service only ever connects to a real Postgres.** It has one code path and one
   kind of database in every environment.
2. **A `docker-compose.yml` provides Postgres 16** for development and tests, on a non-default
   local port so it cannot collide with a Postgres already installed. Docker is the default, not
   a hard dependency: any reachable Postgres works through a connection URL.
3. **Development.** `pnpm run dev` runs the Node app and the budgets service against that
   database through `DATABASE_URL`.
4. **Test mode in the Node app accepts an explicit `TEST_DATABASE_URL`.** When it is set, test
   mode uses it; when it is not, test mode uses in-memory PGlite exactly as before. Test mode
   still never reads `DATABASE_URL`, so the rule "tests cannot touch a real database by accident"
   is kept.
5. **End-to-end tests.** The run creates a fresh database, starts both processes against it, and
   drops it afterwards. A fresh database per run is required because the setup spec depends on
   "no users yet".
6. **Python tests.** They create their own fresh database on the same server and apply the
   repo's SQL migrations from `drizzle/`, so they test against the schema the app really ships.
7. **Node unit tests (vitest) are unchanged.** They keep using in-memory PGlite: they involve
   only the Node process, so neither finding applies.
8. **CI** uses a Postgres service container.
9. **`@electric-sql/pglite-socket` is not added to the project.**

## Evidence for the decision

- All 151 existing end-to-end tests passed on the first run against a fresh Postgres 16
  database, with the Node app in test mode pointed at it. 140 users were created in that
  database during the run, confirming the tests really used it.
- Production already runs the same Node code on Postgres through the same driver.

Confirmed as the steps were built (these were open when the decision was made):

- the budgets service's own behaviour on Postgres: its tests, including the concurrent budget
  cap and the concurrent alert evaluation, run against Postgres 16;
- stability of the end-to-end suite on Postgres: three consecutive full runs of all 166 tests
  passed, and the budgets tests passed five times each in one run;
- the per-run database: `scripts/e2e-server.mjs` creates it, drops it on shutdown, and removes
  any left by an interrupted run at the next start. No database was left behind after the runs
  above.

## Consequences

Gains:

- Transactions, row locks and unique-key waits behave as in production. The atomic budget cap
  and the "at most one alert" guarantee (ADR 0002) are tested on the engine they will run on.
- Development, tests and production share one database engine for everything involving budgets.
- One dependency fewer, and no test-only database server to maintain.

Costs:

- A Postgres is now required for `pnpm run dev` and `pnpm run check`, in addition to `uv`. The
  README's "no setup needed" no longer holds; it changes to "Docker, or a Postgres URL".
- The existing end-to-end tests move from PGlite to Postgres. They are no longer fully
  self-contained: they need the database server to be up.
- The Node app has two database engines in play during development: PGlite for unit tests,
  Postgres for everything else. A behaviour difference between the two would show up as a unit
  test passing and an end-to-end test failing, or the reverse.
- Local data moves: a developer's existing `./data/pg` PGlite data is not migrated to the
  Postgres container.
