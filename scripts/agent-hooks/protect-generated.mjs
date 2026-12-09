//
// Before an edit: refuse to hand-edit a file that a command generates, and
// say which command. A hand edit is lost on the next run or, worse, kept and
// out of step with its source.
//
// Migration SQL files (drizzle/NNNN_*.sql) are not listed: a data-only
// migration is created empty by `drizzle-kit generate --custom` and then
// written by hand.

import { block, readInput, repoPath } from "./lib.mjs";

const GENERATED = [
  [/^src\/routeTree\.gen\.ts$/, "It is rebuilt by `pnpm run build` (and by the dev server) from the files in src/routes/."],
  [/^src\/paraglide\//, "Edit messages/en.json, then run `pnpm run i18n:compile`."],
  [/^services\/budgets\/contract\.json$/, "Change errors.py or schemas.py, then from services/budgets/ run `uv run python -m budgets_service.contract`."],
  [/^drizzle\/meta\//, "Change src/db/schema.ts, then run `pnpm exec drizzle-kit generate --name=<name>`."],
  [/^pnpm-lock\.yaml$/, "Change package.json, then run `pnpm install`."],
  [/^services\/budgets\/uv\.lock$/, "Change pyproject.toml, then from services/budgets/ run `uv lock`."],
];

const file = repoPath(readInput());
if (file) {
  for (const [pattern, fix] of GENERATED) {
    if (pattern.test(file)) {
      block(`${file} is generated; do not edit it by hand. ${fix}`);
    }
  }
}
