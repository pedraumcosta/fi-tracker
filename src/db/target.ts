//
// Which database the app connects to. Pure, so the rule is unit-testable
// without opening a connection.
//
//   - TEST_MODE=1 + TEST_DATABASE_URL → that Postgres (end-to-end runs, where
//     the Python budgets service must share the database; docs/adr/0005)
//   - TEST_MODE=1                     → in-memory PGlite (unit tests)
//   - DATABASE_URL                    → that Postgres (production, and
//     development with the budgets service)
//   - otherwise                       → persistent PGlite at ./data/pg

export type DatabaseTarget =
  | { kind: "postgres"; url: string }
  | { kind: "pglite"; dataDir: string };

export function resolveDatabaseTarget(
  env: Record<string, string | undefined>,
): DatabaseTarget {
  const isTestMode = env.TEST_MODE === "1";
  // Test mode never reads DATABASE_URL: tests must not touch a real database
  // by accident, whatever the local .env says. A test database has to be
  // named explicitly.
  const url = isTestMode ? env.TEST_DATABASE_URL : env.DATABASE_URL;
  if (url) {
    if (!url.startsWith("postgres")) {
      const name = isTestMode ? "TEST_DATABASE_URL" : "DATABASE_URL";
      throw new Error(
        `[DB] ${name} must be a postgres:// connection string, got: ${url}`,
      );
    }
    return { kind: "postgres", url };
  }
  return { kind: "pglite", dataDir: isTestMode ? "memory://" : "./data/pg" };
}
