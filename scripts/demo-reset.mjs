//
// A clean start for the demo (docs/budgets/demo.md), in one command:
//
//   pnpm run demo:reset --email you@example.com
//
//   1. drop and recreate the local development database;
//   2. apply the migrations;
//   3. create one user with that email address, already verified, so budget
//      alert emails are sent;
//   4. add the "Main" account and the demo categories.
//
// It destroys data, so it only works on the Postgres from docker-compose.yml
// (127.0.0.1:54329, database "finance") and only while the dev server is
// stopped. Anything else is refused.

import { randomUUID } from "node:crypto";
import net from "node:net";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import { config } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { seedDemoData } from "./lib/demo-data.mjs";
import {
  COMPOSE_DEV_URL,
  COMPOSE_SERVER_URL,
  fail,
  query,
  requirePostgres,
} from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });

const DEFAULT_PASSWORD = "budgets-demo-2026";

const { values } = parseArgs({
  options: { email: { type: "string" }, password: { type: "string" } },
});
if (!values.email) {
  fail("Usage: pnpm run demo:reset --email you@example.com [--password …]");
}
const email = values.email.trim().toLowerCase();
const password = values.password || DEFAULT_PASSWORD;

// --- Refuse anything that is not the local development database. ---------

const target = new URL(process.env.DATABASE_URL || COMPOSE_DEV_URL);
const local = new URL(COMPOSE_DEV_URL);
const isComposeDatabase =
  ["127.0.0.1", "localhost"].includes(target.hostname) &&
  target.port === local.port &&
  target.pathname === local.pathname;
if (!isComposeDatabase) {
  fail(
    `demo:reset only resets the Postgres from docker-compose.yml (${local.host}${local.pathname}). ` +
      `DATABASE_URL points at ${target.host}${target.pathname}; it was not touched.`,
  );
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port, timeout: 500 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

for (const port of [3000, 8787]) {
  if (await isListening(port)) {
    fail(
      `Something is listening on port ${port}. Stop the dev server first ` +
        "(Ctrl+C in its terminal, or: fuser -k 3000/tcp 8787/tcp), then run this again.",
    );
  }
}

await requirePostgres(COMPOSE_SERVER_URL, "DATABASE_URL");

// --- Recreate, migrate, create the user, seed. ---------------------------

const database = local.pathname.slice(1);
await query(COMPOSE_SERVER_URL, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
await query(COMPOSE_SERVER_URL, `CREATE DATABASE "${database}"`);

const client = new pg.Client({ connectionString: COMPOSE_DEV_URL });
await client.connect();
try {
  // The same migrator, folder and bookkeeping table the app uses at startup,
  // so the app finds nothing left to apply.
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });

  await client.query("BEGIN");
  const userId = randomUUID();
  await client.query(
    `INSERT INTO users (id, username, email, email_verified_at, password_hash)
     VALUES ($1, $2, $3, now(), $4)`,
    [userId, "demo", email, await bcrypt.hash(password, 10)],
  );
  await seedDemoData(client, userId);
  await client.query("COMMIT");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
  fail(err.message);
}
await client.end();

console.log(
  [
    "",
    "The demo database is ready.",
    `  Sign in:   ${email}  /  ${password}`,
    "  Seeded:    account Main; categories Groceries (with Alcohol), Transport, Health, Fun",
    "  Plan:      free (3 budgets)",
    "",
    "Next: pnpm run dev, then open http://127.0.0.1:3000",
    "",
  ].join("\n"),
);
