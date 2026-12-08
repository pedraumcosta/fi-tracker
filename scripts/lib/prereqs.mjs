//
// Preconditions shared by `pnpm run dev`, `pnpm run check` and the
// end-to-end server. The budgets service (services/budgets) is part of the
// app: it needs `uv` to run and a real Postgres to talk to (docs/adr/0005).
// When either is missing we stop with one line that names the fix, instead
// of starting half an app.

import { spawnSync } from "node:child_process";
import pg from "pg";

/** The Postgres from docker-compose.yml (`docker compose up -d db`). */
export const COMPOSE_SERVER_URL =
  "postgres://postgres:postgres@127.0.0.1:54329/postgres";
export const COMPOSE_DEV_URL =
  "postgres://postgres:postgres@127.0.0.1:54329/finance";

export function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

export function requireUv() {
  const result = spawnSync("uv", ["--version"], { stdio: "ignore" });
  if (result.error || result.status !== 0) {
    fail(
      "`uv` is required to run the budgets service (Python). Install it with: " +
        "curl -LsSf https://astral.sh/uv/install.sh | sh",
    );
  }
}

/** Run one statement on a short-lived connection. */
export async function query(url, sql) {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 3000,
  });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

/**
 * Stop unless a Postgres answers at `url`. `variable` is the setting the
 * user would change to point somewhere else.
 */
export async function requirePostgres(url, variable) {
  try {
    await query(url, "SELECT 1");
  } catch (err) {
    const where = new URL(url);
    fail(
      `No Postgres reachable at ${where.hostname}:${where.port || 5432} ` +
        `(${err.code ?? err.message}). Start one with: docker compose up -d db` +
        `  — or set ${variable} to a Postgres you already have.`,
    );
  }
}

/** Same URL, different database name. */
export function withDatabase(url, name) {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}
