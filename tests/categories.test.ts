// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import { deleteCategoryForUser } from "../src/server/categories.server.ts";

let n = 0;

/** A user with a parent category, a child, a transaction, a rule and a
 * receipt item in the child. Ids are unique per call. */
async function seedUser() {
  const u = `cat-del-${++n}-${Date.now()}`;
  await db.insert(schema.users).values({ id: u, username: u, password_hash: "x" });
  await db.insert(schema.accounts).values({ id: `${u}-acc`, user_id: u, name: "Main" });
  await db.insert(schema.categories).values([
    { id: `${u}-parent`, user_id: u, name: "Groceries" },
    { id: `${u}-child`, user_id: u, name: "Dairy", parent_id: `${u}-parent` },
    { id: `${u}-other`, user_id: u, name: "Transport" },
  ]);
  await db.insert(schema.transactions).values({
    id: `${u}-txn`,
    user_id: u,
    account_id: `${u}-acc`,
    date: "2026-07-01",
    amount_minor: -1000,
    category_id: `${u}-child`,
  });
  await db.insert(schema.categorization_rules).values({
    id: `${u}-rule`,
    user_id: u,
    pattern: "milk",
    category_id: `${u}-child`,
  });
  await db.insert(schema.receipts).values({ id: `${u}-rcpt`, user_id: u });
  await db.insert(schema.receipt_items).values({
    id: `${u}-item`,
    receipt_id: `${u}-rcpt`,
    name: "Milk",
    total_price_minor: 500,
    category_id: `${u}-child`,
  });
  // Budgets on the parent, the child and an unrelated category, plus an
  // alert ledger row for the child.
  await db.insert(schema.budgets).values([
    { id: `${u}-b-parent`, user_id: u, category_id: `${u}-parent`, limit_minor: 50000 },
    { id: `${u}-b-child`, user_id: u, category_id: `${u}-child`, limit_minor: 10000 },
    { id: `${u}-b-other`, user_id: u, category_id: `${u}-other`, limit_minor: 20000 },
  ]);
  await db.insert(schema.budget_alerts).values({
    id: `${u}-alert`,
    user_id: u,
    category_id: `${u}-child`,
    month: "2026-07",
    spent_minor: 12000,
    limit_minor: 10000,
  });
  return u;
}

async function snapshot(u: string) {
  const categories = await db
    .select({ id: schema.categories.id })
    .from(schema.categories)
    .where(eq(schema.categories.user_id, u));
  const [txn] = await db
    .select({ category_id: schema.transactions.category_id })
    .from(schema.transactions)
    .where(eq(schema.transactions.id, `${u}-txn`));
  const rules = await db
    .select({ id: schema.categorization_rules.id })
    .from(schema.categorization_rules)
    .where(eq(schema.categorization_rules.user_id, u));
  const [item] = await db
    .select({ category_id: schema.receipt_items.category_id })
    .from(schema.receipt_items)
    .where(eq(schema.receipt_items.id, `${u}-item`));
  const budgets = await db
    .select({ id: schema.budgets.id })
    .from(schema.budgets)
    .where(eq(schema.budgets.user_id, u));
  const alerts = await db
    .select({ id: schema.budget_alerts.id })
    .from(schema.budget_alerts)
    .where(eq(schema.budget_alerts.user_id, u));
  return {
    budgets: budgets.map((b) => b.id).sort(),
    alerts: alerts.length,
    categories: categories.map((c) => c.id).sort(),
    txnCategory: txn.category_id,
    rules: rules.length,
    itemCategory: item.category_id,
  };
}

describe("deleteCategoryForUser", () => {
  let a: string;
  let b: string;

  beforeEach(async () => {
    a = await seedUser();
    b = await seedUser();
  });

  it("another user's category looks like 'not found' and nothing of theirs changes", async () => {
    const before = await snapshot(a);

    for (const id of [`${a}-parent`, `${a}-child`]) {
      expect(await deleteCategoryForUser(b, id)).toEqual({
        error: "Category not found",
      });
    }

    expect(await snapshot(a)).toEqual(before);
  });

  it("cannot reassign into another user's category", async () => {
    const before = await snapshot(b);

    expect(
      await deleteCategoryForUser(b, `${b}-child`, `${a}-other`),
    ).toEqual({ error: "Reassignment target category does not exist" });

    expect(await snapshot(b)).toEqual(before);
  });

  it("an unknown id is 'not found'", async () => {
    expect(await deleteCategoryForUser(a, "no-such-category")).toEqual({
      error: "Category not found",
    });
  });

  it("deletes the category and its descendants, uncategorizing dependants", async () => {
    expect(await deleteCategoryForUser(a, `${a}-parent`)).toEqual({
      success: true,
    });

    expect(await snapshot(a)).toEqual({
      // Budgets on the deleted categories go with them; the unrelated one stays.
      budgets: [`${a}-b-other`],
      alerts: 0,
      categories: [`${a}-other`],
      txnCategory: null,
      rules: 0,
      itemCategory: null,
    });
    // The other user is untouched.
    expect((await snapshot(b)).categories).toHaveLength(3);
  });

  it("reassigns transactions to the target category", async () => {
    expect(
      await deleteCategoryForUser(a, `${a}-parent`, `${a}-other`),
    ).toEqual({ success: true });

    const after = await snapshot(a);
    expect(after.txnCategory).toBe(`${a}-other`);
    // The limit is not moved onto the target: its own budget is unchanged
    // and the deleted categories' budgets are gone.
    expect(after.budgets).toEqual([`${a}-b-other`]);
    expect(after.alerts).toBe(0);
  });

  it("refuses to reassign to the category being deleted or one of its descendants", async () => {
    const before = await snapshot(a);

    for (const target of [`${a}-parent`, `${a}-child`]) {
      expect(
        await deleteCategoryForUser(a, `${a}-parent`, target),
      ).toEqual({
        error: "Cannot reassign transactions to the category being deleted",
      });
    }

    expect(await snapshot(a)).toEqual(before);
  });
});
