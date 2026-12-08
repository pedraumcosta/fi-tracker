//
// Demo data for one user: a "Main" account and the categories the demo
// script uses (docs/budgets/demo.md). Run it after creating the account:
//
//   pnpm run demo:seed --email you@example.com
//
// It only adds what is missing, so it is safe to run twice. It writes no
// budgets and no transactions: those are the demo.

import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import pg from "pg";
import { COMPOSE_DEV_URL, fail } from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });

const { values } = parseArgs({ options: { email: { type: "string" } } });
if (!values.email) fail("Usage: pnpm run demo:seed --email you@example.com");

// name, parent name
const CATEGORIES = [
  ["Groceries", null],
  ["Alcohol", "Groceries"],
  ["Transport", null],
  ["Health", null],
  ["Fun", null],
];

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
  const userId = user.rows[0].id;
  const added = [];

  const account = await client.query(
    "SELECT 1 FROM accounts WHERE user_id = $1 AND name = 'Main'",
    [userId],
  );
  if (account.rowCount === 0) {
    await client.query(
      "INSERT INTO accounts (id, user_id, name) VALUES ($1, $2, 'Main')",
      [randomUUID(), userId],
    );
    added.push("account Main");
  }

  const ids = new Map();
  for (const [name, parent] of CATEGORIES) {
    const parentId = parent ? ids.get(parent) : null;
    const existing = await client.query(
      "SELECT id FROM categories WHERE user_id = $1 AND name = $2 AND parent_id IS NOT DISTINCT FROM $3",
      [userId, name, parentId],
    );
    if (existing.rowCount > 0) {
      ids.set(name, existing.rows[0].id);
      continue;
    }
    const id = randomUUID();
    await client.query(
      "INSERT INTO categories (id, user_id, name, parent_id) VALUES ($1, $2, $3, $4)",
      [id, userId, name, parentId],
    );
    ids.set(name, id);
    added.push(`category ${parent ? `${parent} › ` : ""}${name}`);
  }
  await client.query("COMMIT");
  console.log(added.length ? `Added: ${added.join(", ")}.` : "Nothing to add.");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
  fail(err.message);
}
await client.end();
