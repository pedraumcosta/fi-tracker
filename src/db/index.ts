import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema.ts";
import { runMigrations } from "./migrate.ts";
import { resolveDatabaseTarget } from "./target.ts";
import { logger } from "#/server/logger";

// Driver selection lives in ./target.ts (one dialect — Postgres — in a real
// server or embedded PGlite).

/** Canonical DB type — PGlite databases are query-API compatible. */
export type Db = NodePgDatabase<typeof schema>;

async function createDb(): Promise<Db> {
  const target = resolveDatabaseTarget(process.env);
  if (target.kind === "postgres") {
    logger.info("connecting to Postgres via node-postgres pool");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const pg = (await import("pg")).default;
    const pool = new pg.Pool({ connectionString: target.url, max: 10 });
    const db = drizzle(pool, { schema });
    logger.info("running migrations");
    await runMigrations(db, "node-postgres");
    return db;
  }

  logger.info({ dataDir: target.dataDir }, "starting PGlite");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite(target.dataDir);
  const db = drizzle(client, { schema });
  logger.info("running migrations");
  await runMigrations(db, "pglite");
  return db as unknown as Db;
}

export const db: Db = await createDb();

export { schema };
