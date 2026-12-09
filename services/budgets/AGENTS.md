# Working in `services/budgets/` (the Python budgets service)

FastAPI, SQLAlchemy Core, psycopg 3, managed with `uv`. It owns budget behaviour: limits, spent,
states, the budget cap, alerts and the alert email. `docs/adr/0001` says why it is a separate
service, `docs/adr/0004` what "spent" means, `GLOSSARY.md` defines the terms.

## Running it

- From this folder: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`,
  `uv run mypy`. From the repository root, `pnpm run check:py` runs all four.
- The service and its tests need a real Postgres (`docs/adr/0005`): `docker compose up -d db`
  from the root starts one on local port 54329.
- The tests create a database of their own, apply the SQL migrations from `drizzle/`, and drop it.

## Rules

- **Every query filters by user id.** The user id comes only from the verified service token
  (`src/budgets_service/auth.py`), never from a request body, a path or a tool argument.
- **Reads never send email.**
- **Creating a budget or changing a limit goes through `src/budgets_service/changes.py`**: it
  commits the write, then runs the alert check, then reads the status. HTTP handlers only
  translate HTTP. A new way to change a budget calls that module.
- **The budget cap is read here and nowhere else** (`BILLING_FREE_MAX_BUDGETS`). The Node app
  shows what this service answers.
- **Drizzle owns the schema.** This service never migrates.
  `src/budgets_service/tables.py` mirrors `src/db/schema.ts` in the Node app, and
  `tests/test_schema_contract.py` fails when they differ. Follow
  `.claude/skills/add-migration/SKILL.md`.
- **The HTTP contract is a file**, `contract.json`, generated from `errors.py` and `schemas.py`.
  Follow `.claude/skills/change-budgets-contract/SKILL.md` when either changes.
- **The MCP endpoint (`/mcp`) is read-only** and exists only outside production. Its tools call
  the same `service` functions as the HTTP API. Do not add a tool that writes (`docs/adr/0001`,
  "MCP tools"). A token for it: `pnpm run mcp:token --email <address>` from the root.
- **Money is an integer in minor units.** Spent is the sum of expenses; income and refunds do not
  reduce it.
