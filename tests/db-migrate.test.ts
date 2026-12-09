import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { assertSchemaUpToDate, runMigrations } from "#/db/migrate";

const migrationsFolder = join(process.cwd(), "drizzle");

function freshDb() {
  const client = new PGlite();
  return drizzle(client);
}

/** Copy of the migrations folder whose journal stops after `count` entries. */
function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(migrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: unknown[];
  };
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

// Each test starts an in-memory Postgres and applies every migration. On a
// CI runner that takes 3-5 s, which is at Vitest's 5 s default, so the limit
// is set here. It only bounds a hang; it does not make a passing test slower.
const DB_BOOT_TIMEOUT_MS = 30_000;

describe("startup migrations", { timeout: DB_BOOT_TIMEOUT_MS }, () => {
  it("applies all migrations to an empty database and is idempotent", async () => {
    const db = freshDb();
    await runMigrations(db, "pglite", migrationsFolder);

    const result = await db.execute(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = new Set(
      (result.rows as Array<{ table_name: string }>).map((t) => t.table_name),
    );
    for (const table of [
      "users",
      "accounts",
      "transactions",
      "receipts",
      "budgets",
      "budget_alerts",
    ]) {
      expect(names.has(table), table).toBe(true);
    }

    // Second run applies nothing and does not throw.
    const applied = async () => {
      const res = await db.execute(
        sql`SELECT count(*)::int AS c FROM drizzle.__drizzle_migrations`,
      );
      return (res.rows[0] as { c: number }).c;
    };
    const before = await applied();
    await runMigrations(db, "pglite", migrationsFolder);
    expect(await applied()).toBe(before);
  });

  it("assertSchemaUpToDate throws when migrations are missing", async () => {
    const db = freshDb();
    await runMigrations(db, "pglite", migrationsFolder);

    await db.execute(
      sql`DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)`,
    );

    await expect(assertSchemaUpToDate(db, migrationsFolder)).rejects.toThrow(
      /Schema out of date/,
    );
  });

  it("0004 turns positive receipt transactions into expenses and nothing else", async () => {
    const db = freshDb();
    // Schema as it was before the fix (migrations 0000-0003).
    await runMigrations(db, "pglite", migrationsUpTo(4));

    await db.execute(
      sql`INSERT INTO users (id, username, password_hash) VALUES ('u1', 'u1', 'x')`,
    );
    await db.execute(
      sql`INSERT INTO accounts (id, user_id, name) VALUES ('a1', 'u1', 'Main')`,
    );
    await db.execute(sql`
      INSERT INTO transactions (id, user_id, account_id, date, amount_minor, source) VALUES
        ('receipt-positive', 'u1', 'a1', '2026-07-01', 3699, 'receipt'),
        ('receipt-negative', 'u1', 'a1', '2026-07-01', -3699, 'receipt'),
        ('manual-income',    'u1', 'a1', '2026-07-01', 500000, 'manual'),
        ('import-income',    'u1', 'a1', '2026-07-01', 1200, 'pko'),
        ('manual-expense',   'u1', 'a1', '2026-07-01', -250, 'manual')
    `);

    await runMigrations(db, "pglite", migrationsFolder);

    const result = await db.execute(
      sql`SELECT id, amount_minor FROM transactions ORDER BY id`,
    );
    const amounts = Object.fromEntries(
      (result.rows as Array<{ id: string; amount_minor: number }>).map((r) => [
        r.id,
        r.amount_minor,
      ]),
    );
    expect(amounts).toEqual({
      "receipt-positive": -3699,
      "receipt-negative": -3699,
      "manual-income": 500000,
      "import-income": 1200,
      "manual-expense": -250,
    });
  });
});
