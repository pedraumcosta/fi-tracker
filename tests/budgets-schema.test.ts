// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { beforeAll, describe, expect, it } from "vitest";
import { db, schema } from "../src/db/index.ts";

// The budgets tables are written by the Python budgets service, not by this
// app. These tests pin the database-level guarantees that service relies on.

const u = "budget-schema-user";

beforeAll(async () => {
  await db.insert(schema.users).values({ id: u, username: u, password_hash: "x" });
  await db.insert(schema.categories).values([
    { id: `${u}-cat`, user_id: u, name: "Groceries" },
    { id: `${u}-cat2`, user_id: u, name: "Transport" },
  ]);
  await db.insert(schema.budgets).values({
    id: `${u}-budget`,
    user_id: u,
    category_id: `${u}-cat`,
    limit_minor: 50000,
  });
});

describe("budgets table", () => {
  it("allows at most one budget per user and category", async () => {
    await expect(
      db.insert(schema.budgets).values({
        id: `${u}-budget-dup`,
        user_id: u,
        category_id: `${u}-cat`,
        limit_minor: 10000,
      }),
    ).rejects.toThrow();
  });

  it("rejects a limit that is zero or negative", async () => {
    for (const limit of [0, -1]) {
      await expect(
        db.insert(schema.budgets).values({
          id: `${u}-budget-${limit}`,
          user_id: u,
          category_id: `${u}-cat2`,
          limit_minor: limit,
        }),
      ).rejects.toThrow();
    }
  });
});

describe("budget_alerts ledger", () => {
  const alert = (id: string, month: string) => ({
    id,
    user_id: u,
    category_id: `${u}-cat`,
    month,
    spent_minor: 51000,
    limit_minor: 50000,
  });

  it("inserts once per user, category and month; a second insert is a no-op", async () => {
    const first = await db
      .insert(schema.budget_alerts)
      .values(alert(`${u}-alert-1`, "2026-07"))
      .onConflictDoNothing()
      .returning({ id: schema.budget_alerts.id });
    const second = await db
      .insert(schema.budget_alerts)
      .values(alert(`${u}-alert-2`, "2026-07"))
      .onConflictDoNothing()
      .returning({ id: schema.budget_alerts.id });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it("a new month inserts again", async () => {
    const next = await db
      .insert(schema.budget_alerts)
      .values(alert(`${u}-alert-3`, "2026-08"))
      .onConflictDoNothing()
      .returning({ id: schema.budget_alerts.id });
    expect(next).toHaveLength(1);
  });
});
