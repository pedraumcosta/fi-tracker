//
// The data the demo script starts from (docs/budgets/demo.md): a "Main"
// account and five categories for one user. Shared by `pnpm run demo:seed`
// and `pnpm run demo:reset`.
//
// It only adds what is missing, so running it twice is safe. It writes no
// budgets and no transactions: those are the demo.

import { randomUUID } from "node:crypto";

// name, parent name
const CATEGORIES = [
  ["Groceries", null],
  ["Alcohol", "Groceries"],
  ["Transport", null],
  ["Health", null],
  ["Fun", null],
];

/**
 * Add the demo account and categories for `userId` on an open `pg` client.
 * The caller owns the transaction. Returns what was added, for the message.
 */
export async function seedDemoData(client, userId) {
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
  return added;
}
