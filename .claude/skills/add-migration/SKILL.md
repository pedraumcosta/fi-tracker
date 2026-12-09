---
name: add-migration
description: Use when the database schema changes or existing rows must be rewritten - a new table or column in src/db/schema.ts, a data fix, anything that adds a file under drizzle/. Covers the Drizzle command that works, the Python mirror, and what a user-owned table must also get.
---

# Add a migration

Drizzle is the only migration tool. The Node app applies migrations at startup; the Python
budgets service never migrates and only mirrors the tables it uses.

## Steps

1. **Change `src/db/schema.ts`.** For a data-only change, skip this step.
2. **Generate the migration.**
   - Schema change: `pnpm exec drizzle-kit generate --name=<short_name>`.
   - Data-only change: `pnpm exec drizzle-kit generate --custom --name=<short_name>`, then write
     the SQL into the empty file it created.
   - `pnpm run db:generate -- --name=…` does not pass the name on; use the commands above.
   - Never edit a migration that already exists, and never edit `drizzle/meta/` by hand.
3. **Read the generated SQL.** It must do only what you meant. A new foreign key to `users`
   needs the delete behaviour you intend.
4. **If the table holds one user's data** (it has a `user_id` column), it also needs:
   - an entry in `OWNED_TABLES` in `src/server/ownership.server.ts`, and a row in
     `tests/authorization.test.ts`;
   - its rows in the data export and in account deletion, in the right order for foreign keys
     (`src/server/compliance.server.ts`, `tests/compliance.test.ts`).
5. **If the budgets service reads or writes the table**, update
   `services/budgets/src/budgets_service/tables.py` to match.
6. **Test the migration.** Add the table to the list in `tests/db-migrate.test.ts`. For a
   data-only migration, add a test there that migrates up to the previous migration, inserts
   rows of each kind, migrates, and asserts every row (the test for migration 0004 is the model).

## Done when

- `pnpm exec vitest run tests/db-migrate.test.ts` passes.
- `pnpm run check:py` passes: `services/budgets/tests/test_schema_contract.py` compares `tables.py` with the
  migrated schema.
- `pnpm run check` passes.
