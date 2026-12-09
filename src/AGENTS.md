# Working in `src/` (the Node app)

TanStack Start with file routes in `src/routes/`, server code in `src/server/`, the schema in
`src/db/schema.ts`. Consult the TanStack Start docs before using an API you have not used here:
list them with
`curl -s "https://api.github.com/repos/TanStack/router/contents/docs/start/framework/react/guide" | jq -r '.[].name'`
and read one at `https://raw.githubusercontent.com/TanStack/router/main/docs/start/framework/react/guide/<name>`.

## The server boundary

Server code that reaches the client bundle breaks hydration. Two file kinds keep it out:

- **`src/server/*.functions.ts`** exports `createServerFn` wrappers. Importing them anywhere is
  safe: the build replaces the handler bodies with RPC stubs.
- **`src/server/*.server.ts`** holds server-only logic (queries, rules). Only `*.functions.ts`
  and server routes import it. Unit tests import it directly and run against the in-memory
  database, which is why logic worth testing goes here and not in a handler.

A route **component** imports server functions only: never `#/db`, `#/server/session` or a
`*.server.ts` file. Route files that are server handlers with no component (`api.*.ts`,
`health*.ts`, `test-*.ts`) are server code and may.

## Calling the server from a component

Use TanStack Query. `src/routes/_authed/categories.tsx` with `src/server/categories.functions.ts`
is the model to copy:

- wrap each server function with `useServerFn`;
- read with `useQuery`, write with `useMutation`;
- keep query keys as `const` tuples at module level, and invalidate them in `onSuccess`;
- a server function answers `{ success, data }` or `{ error }`; check for `error`. The budgets
  functions answer `{ ok: true, data }` or `{ ok: false, code }` (`src/lib/budgets-view.ts`).

A decision a component makes (what a row shows, whether a form is valid) is a pure function in
`src/lib/` with unit tests; the component renders its result.

## Data

- **Every query on a table with a `user_id` column filters by the user in the same statement.**
  `tests/tenant-scope.test.ts` fails otherwise. If the filter is real but not visible in the
  statement, put `// tenant-scope: <reason>` directly above it, and make the reason true.
- **Check an id that came from the client before the first write**, with `ownedEntityExists` or
  `ownedCategoryIds` from `src/server/ownership.server.ts`. To the caller, another user's row is
  "not found".
- **A query whose row order is used has an `ORDER BY`.**
- **Code that writes transactions or changes categories reports it** after its own commit with
  `checkBudgetAlertsAfter(userId, trigger)` from `src/server/alert-triggers.server.ts`
  (`docs/adr/0002`). For a new kind of change, add a trigger to that module first.
  `tests/alert-triggers.test.ts` fails when a write has no report.
- **Budgets:** the Node app only proxies (`src/server/budgets-client.server.ts`). It keeps what
  must run inside its own transactions: data export, account deletion and category clean-up.
- **Money** is an integer in minor units; format and parse with `src/lib/money.ts`.
- **Schema changes** follow `.claude/skills/add-migration/SKILL.md`.

## User interface

- **All user-facing text is a Paraglide message.** Add the key to `messages/en.json`, run
  `pnpm run i18n:compile`, and use `m.<key>()` from `#/paraglide/messages`.
- **React hooks list every value they read.** The linter enforces it; do not silence it.
