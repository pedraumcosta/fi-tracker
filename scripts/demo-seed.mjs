//
// Demo data for one user: a "Main" account and the categories the demo
// script uses (docs/budgets/demo.md). Run it after creating the account:
//
//   pnpm run demo:seed --email you@example.com
//
// It only adds what is missing, so it is safe to run twice. It writes no
// budgets and no transactions: those are the demo.

import { parseArgs } from "node:util";
import { config } from "dotenv";
import pg from "pg";
import { seedDemoData } from "./lib/demo-data.mjs";
import { COMPOSE_DEV_URL, fail } from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });

const { values } = parseArgs({ options: { email: { type: "string" } } });
if (!values.email) fail("Usage: pnpm run demo:seed --email you@example.com");

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL || COMPOSE_DEV_URL,
});
await client.connect();
try {
  await client.query("BEGIN");
  const user = await client.query(
    "SELECT id FROM users WHERE lower(email) = lower($1)",
    [values.email],
  );
  if (user.rowCount !== 1) {
    throw new Error(`No user with the email address ${values.email}. Create the account first.`);
  }
  const added = await seedDemoData(client, user.rows[0].id);
  await client.query("COMMIT");
  console.log(added.length ? `Added: ${added.join(", ")}.` : "Nothing to add.");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
  fail(err.message);
}
await client.end();
