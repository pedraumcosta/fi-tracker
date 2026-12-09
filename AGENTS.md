## PNPM

This repo is using `pnpm` for dependency control. Do not use `npm` for any commands. Use `pnpm install`, `pnpm run`, etc.

## Self-verification steps

After every piece of work, make sure to do a round of self-verification and fixing to keep the codebase in a good shape. **Running `pnpm run check` is required** — it runs all available checks together: typecheck, lint and unit tests for the Node app; lint, type check and tests for the Python budgets service; and the E2E tests.

`pnpm run check` needs `uv` and a running Postgres (`docker compose up -d db`). It stops at once with the fix if either is missing. It also fails if `CLAUDE.md` and `AGENTS.md` differ: make every change to both.

Individual commands are still available if you need them:

- For Typescript type-checks, use `pnpm run typecheck` which uses Typescript Native Preview.
- For Linting, use `pnpm run lint`
- For unit tests, run `pnpm run test`
- For the Python service (ruff, mypy, pytest), run `pnpm run check:py`
- For E2E tests, run `pnpm run test:e2e`

## Budgets service (Python)

Monthly category budgets are implemented by a separate Python service in `services/budgets/`
(FastAPI, SQLAlchemy Core, psycopg 3). Read `docs/adr/` and `docs/budgets/plan.md` before
changing anything about budgets; `GLOSSARY.md` defines the terms.

**Running it.** Use `uv`, never `pip`. The service and its tests need a real Postgres
(`docs/adr/0005`); the default is the one in `docker-compose.yml`.

- `docker compose up -d db` starts Postgres 16 on local port 54329. It restarts with Docker; run the command again if the check says no Postgres is reachable.
- `pnpm run dev` starts the Node app and the budgets service together (ports 3000 and 8787). Stop them by port: `fuser -k 3000/tcp 8787/tcp`. A match on the process name (`pkill -f`) also matches the shell that runs it. `pnpm run dev:app` starts the Node app alone; the Budgets page then shows its "unavailable" state.
- From `services/budgets/`: `uv run pytest`, `uv run ruff check .`, `uv run mypy`.
- The Python tests create their own database, apply the SQL migrations from `drizzle/`, and drop it.
- The E2E run starts both processes against a database of its own (`scripts/e2e-server.mjs`). Budget alert emails captured in that run are read from the service's test-only `GET /test/emails` (see `tests/e2e/budgets.spec.ts`).

**Rules.**

- **Budget behaviour lives in Python**: limits, spent, states, the budget cap, alerts and the
  alert email. The cap (`BILLING_FREE_MAX_BUDGETS`) is read by the service only; the Billing
  page shows what the service answers. The Node app only proxies to the service. Node keeps what must run inside its own
  transactions: data export, account deletion and category clean-up.
- **Drizzle is the only migration tool.** Change the schema in `src/db/schema.ts` and generate a
  migration with `pnpm exec drizzle-kit generate --name=<name>` (add `--custom` for a data-only
  migration). `pnpm run db:generate -- --name=…` does not pass the name on. Then update `services/budgets/src/budgets_service/tables.py` to match; the contract
  test (`tests/test_schema_contract.py`) fails if they differ.
- **The HTTP contract between the two processes is a file**: `services/budgets/contract.json`
  (error codes, response fields, the limit bound, an example response). After changing
  `errors.py` or `schemas.py`, regenerate it from `services/budgets/` with
  `uv run python -m budgets_service.contract`; then `tests/budgets-contract.test.ts` says what
  the Node app must learn (`src/lib/budgets-contract.ts`, the response schemas in
  `src/server/budgets-client.server.ts`).
- **Every Python query filters by user id.** The user id comes only from the verified service
  token, never from a request body or path.
- **Code that writes transactions or changes categories reports it** with
  `checkBudgetAlertsAfter(userId, trigger)` from `src/server/alert-triggers.server.ts`, after its
  own commit (`docs/adr/0002`). That module lists every trigger and decides which ones need an
  alert check; deletes are listed as "skip". `tests/alert-triggers.test.ts` fails when a write
  has no report. For a new kind of change, add a trigger there first.
- **Creating a budget or changing a limit goes through `changes.py`** in the service: it
  commits the write, then runs the alert check, then reads the status. HTTP handlers only
  translate HTTP; a new way to change a budget calls that module.
- **Reads never send email.**
- **The MCP endpoint (`/mcp` on the service) is read-only** and exists only outside production.
  Its tools call the same `service` functions as the HTTP API and take the user id from their
  own kind of token (`pnpm run mcp:token --email …`), never from a tool argument. Do not add a
  tool that writes (`docs/adr/0001`, "MCP tools").

## Documentation reference

### Tanstack Start

- Tanstack Start documentation can be found here: https://github.com/TanStack/router/tree/main/docs/start/framework/react
- Use this command to get the list of documentation files: `curl -s "https://api.github.com/repos/TanStack/router/contents/docs/start/framework/react/guide" | jq -r '.[].name'`
- Use links like `https://raw.githubusercontent.com/TanStack/router/main/docs/start/framework/react/overview.md` to get the raw markdown contents of the documentation.
- ALWAYS consult documentation when working with Tanstack Start.
- When need to access server data from the routes components, ALWAYS use correct Tanstack Start conventions of server functions - `https://github.com/TanStack/router/blob/main/docs/start/framework/react/guide/server-functions.md`. You need to avoid leaking server-side bundle files into the client bundle, otherwise hydration will fail.

**Server function rule (CRITICAL):** Route components in `src/routes/` may ONLY import server functions — they must NEVER directly import from `#/db`, `#/server/session`, or any server-only modules. This prevents server bundle leakage into the client bundle, which breaks hydration.

**Server function organization (TanStack Start recommended pattern):**

Per [TanStack Start docs](https://github.com/TanStack/router/blob/main/docs/start/framework/react/guide/server-functions.md#file-organization), split server logic into two file types:

- **`*.functions.ts`** — Export `createServerFn` wrappers. Safe to import from anywhere, including client components. The build process replaces handler bodies with RPC stubs in the client bundle.
- **`*.server.ts`** — Server-only helpers (DB queries, business logic, aggregation). Only imported inside `.functions.ts` handlers. Never imported from route components or client code.

This split keeps the server boundary intact (routes only import `.functions.ts`) while making the server logic directly testable in unit tests — import from `*.server.ts`, use the in-memory DB, and test the full SQL → response pipeline.

### Using TanStack Query with server functions

Always use **TanStack Query** (`@tanstack/react-query`) in route components to call server functions. This provides caching, background refetching, mutation handling, and automatic invalidation. See `src/routes/_authed/categories.tsx` and `src/server/categories.functions.ts` for a complete reference pattern.

**Pattern:**

1. **Define server functions** in `src/server/*.functions.ts` using `createServerFn` with `inputValidator` for schema validation.
2. **In route components**, wrap each server function with `useServerFn` to get a callable version:
   ```ts
   const getCategoriesFn = useServerFn(getCategories);
   ```
3. **For data fetching**, use `useQuery` with the wrapped server function as the query function:
   ```ts
   const CATEGORIES_QUERY_KEY = ["categories"] as const;

   const { data: categories = [], isLoading } = useQuery({
     queryKey: CATEGORIES_QUERY_KEY,
     queryFn: () => getCategoriesFn(),
   });
   ```
4. **For mutations** (create/update/delete), use `useMutation` with `inputValidator`-validated server functions:
   ```ts
   const createMutation = useMutation({
     mutationFn: (data: { name: string; parentId: string | null; color: string }) =>
       createCategoryFn({ data }),
     onSuccess: () => {
       queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY });
     },
   });
   ```
5. **Always invalidate** the relevant query keys after successful mutations to keep the cache fresh.
6. **Define query keys** as `const` tuples at the module level (e.g., `const CATEGORIES_QUERY_KEY = ["categories"] as const`) so they can be shared between `useQuery` and `invalidateQueries`.
7. **Handle errors** from mutations by checking for `{ error }` in the result, since server functions return `{ success, data }` or `{ error }`.

### Writing E2E tests

**Every user-facing feature MUST have end-to-end Playwright tests.** Do not skip E2E tests for any feature that involves user interaction, data mutations, or UI state changes.
Use your e2e writing skill.

- Write E2E tests under `tests/e2e/` using the Playwright test framework.
- Cover the **happy path** for all CRUD operations and key user flows.
- Cover **error paths**: validation errors, empty states, permission denials, and server-side error handling.
- Cover **edge cases**: empty lists, loading states, concurrent mutations, and stale data scenarios.
- Use `await expect()` assertions to verify UI elements, form inputs, buttons, and page state changes.
- Use `page.getByRole()` and `page.getByLabel()` for accessible selectors — avoid CSS selectors or text-based locators unless necessary.
- Tests run in parallel, so each test must use unique entities (unique names, emails, IDs) to avoid interference. Never share state between tests.
- Playwright automatically manages the server lifecycle (the built app and the budgets service) — do not start or stop the servers manually.
- When adding a new feature, write E2E tests **before** or **alongside** the implementation, not after. This ensures test coverage is not an afterthought.
- Reference existing E2E tests in `tests/e2e/` for patterns and conventions.

**When an E2E test fails, read the evidence before changing anything:**

- `test-results/<test>/error-context.md` is the page as it was at the failure. Read it first: it usually shows the cause.
- `test-results/<test>/trace.zip` is the full trace (`pnpm exec playwright show-trace <file>`).
- `e2e-logs/servers.log` has the logs of the Node app and the budgets service for the run.
- A test that fails only sometimes has a cause. Find it; do not add a retry or a longer wait. Reproduce with `pnpm run test:e2e:repeat <spec> -g "<name>"` (30 runs), and run the same command on every new or changed test.
- Wait for a condition with a retrying assertion (`await expect(locator)...`, `expect.poll`). `page.waitForTimeout` fails the check (`tests/e2e-conventions.test.ts`).

### Playwright Test

- Playwright test documentation can be found here: `curl -s "https://api.github.com/repos/microsoft/playwright/contents/docs/src" | jq -r '.[].name' | grep 'test-'`

### Drizzle (orm)

- https://orm.drizzle.team/

### Playwright CLI

Use playwright-cli to open the browser at localhost:3000 after starting the dev server for manual testing of the features or working dev server.
`playwright-cli --help` to learn how to use it.

### Internationalization (i18n) with Paraglide JS

This project uses [Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs), a build-time i18n library for Vite. **All user-facing text in the UI MUST use Paraglide messages — never hardcode English strings.**

**Import:**
```ts
import { m } from "#/paraglide/messages";
```

**Usage:**
```ts
m.nav_dashboard();                          // simple message
m.current_locale({ locale: "en" });         // message with parameters
```

**Adding new messages:** Add keys to `messages/en.json`, then run `pnpm run i18n:compile` to regenerate `src/paraglide/`.

---
