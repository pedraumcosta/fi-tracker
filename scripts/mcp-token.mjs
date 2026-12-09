//
// `pnpm run mcp:token --email you@example.com [--hours 8]`
//
// Prints a read-only MCP token for one user (docs/adr/0001, "MCP tools").
// The token tool is part of the Python budgets service; this wrapper gives
// it the same database default as `pnpm run dev`: DATABASE_URL from the
// environment or .env, or else the Postgres in docker-compose.yml.

import { spawnSync } from "node:child_process";
import { config } from "dotenv";
import { COMPOSE_DEV_URL, requireUv } from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });
requireUv();

const result = spawnSync(
  "uv",
  [
    "run", "--project", "services/budgets", "--frozen",
    "python", "-m", "budgets_service.mcp_token",
    ...process.argv.slice(2),
  ],
  {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL || COMPOSE_DEV_URL },
  },
);
process.exit(result.status ?? 1);
