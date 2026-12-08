//
// First step of `pnpm run check`: fail fast, with the fix, when the Python
// toolchain or the test Postgres is missing — before minutes are spent on
// the TypeScript checks.

import { COMPOSE_SERVER_URL, requirePostgres, requireUv } from "./lib/prereqs.mjs";

requireUv();
await requirePostgres(
  process.env.BUDGETS_TEST_SERVER_URL || COMPOSE_SERVER_URL,
  "BUDGETS_TEST_SERVER_URL",
);
