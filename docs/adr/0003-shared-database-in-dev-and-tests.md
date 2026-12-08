# ADR 0003: In development and tests, Python reaches the embedded database through a socket

**Status:** superseded by [ADR 0005](0005-real-postgres-for-the-budgets-service.md) · **Date:** 2026-12-08

> **Superseded before implementation.** This record named one unproven point: how the socket
> behaves when Node and Python use the database at the same time. Two spikes then showed it is
> not safe: a Node write can be lost inside a Python transaction, and concurrent connections can
> run each other's statements. The fallback named below (a real Postgres) is now the decision.
> The text is kept unchanged as the record of what was decided at the time and why.

## Context

The Node app runs on Postgres in three shapes (`src/db/index.ts`):

- production: a real Postgres through `DATABASE_URL`;
- local development: PGlite, an embedded Postgres, stored under `./data/pg`;
- tests (`TEST_MODE=1`): PGlite in memory. Test mode deliberately ignores `DATABASE_URL` so tests
  can never touch a real database.

PGlite lives inside the Node process. The Python budgets service (ADR 0001) needs to read
transactions, categories, users and subscriptions, and write budgets, in the same database.

The existing setup has two properties worth keeping: a new developer needs no database
installed, and `pnpm run check` is hermetic.

## Options considered

| Option | Summary | Outcome |
|---|---|---|
| A. PGlite socket | Node exposes its PGlite over the Postgres wire protocol on a local port | Chosen |
| B. Docker Postgres for dev and tests | Both processes use a real Postgres everywhere | Fallback: adds a Docker requirement, changes how all 150 existing end-to-end tests run, and needs a fresh database per run |
| C. Python never touches the database | Node passes data in and stores results | Rejected: the service would own no behaviour worth the split |
| D. Embedded Postgres started from Python | A pip package that bundles Postgres binaries | Rejected: an extra, less maintained dependency, and Node's test mode would still need changing |

## Decision

- When `PGLITE_SOCKET_PORT` is set, Node starts a `PGLiteSocketServer` bound to `127.0.0.1` on
  that port, next to its in-process database. Development and the Playwright run set it.
- The Python service connects to that port with its normal Postgres driver. In production the
  variable is unset and both processes use `DATABASE_URL`. The Python code has one code path.
- Python's own tests use a small script, `scripts/pglite-server.mjs`, that starts an in-memory
  PGlite, applies the repo's migrations and listens on a free port.
- The socket package is pinned to `@electric-sql/pglite-socket@0.2.7`, the release whose peer
  dependency matches the repo's PGlite 0.5.4. PGlite itself is not upgraded.

## Evidence

A spike ran eight concurrent `psycopg` transactions (inserts and a recursive query) against a
PGlite instance served this way, while Node kept querying in-process. All transactions
completed, Node saw the committed rows, and `ON CONFLICT DO NOTHING RETURNING` behaved as on
regular Postgres.

Not yet shown: behaviour under the full parallel Playwright suite.

## Consequences

- No new requirement for developers beyond Python itself; the test run stays hermetic.
- PGlite is a single-connection database; the socket server multiplexes clients. Its
  documentation warns that not every multi-connection use case is guaranteed to work.
- The transactional alert send (ADR 0002) relies on a second writer waiting on a unique key. That
  is exercised against PGlite in the Python tests, and against real Postgres in the container run.
- The socket is unauthenticated, so it is bound to localhost and never enabled in production.
- One more pinned dependency that must move together with PGlite.

## Fallback

If the socket proves unreliable under the full parallel suite, switch to option B: a Postgres
container for development, tests and CI, with test mode accepting an explicit test database URL.
Only connection configuration changes; the Python service and its tests stay as they are.
