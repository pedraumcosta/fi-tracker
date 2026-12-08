import { describe, expect, it } from "vitest";
import { resolveDatabaseTarget } from "../src/db/target.ts";

const REAL = "postgres://app:secret@db.example.com:5432/finance";
const TEST = "postgres://postgres:postgres@127.0.0.1:54329/e2e_run";

describe("database target selection", () => {
  it("uses DATABASE_URL outside test mode", () => {
    expect(resolveDatabaseTarget({ DATABASE_URL: REAL })).toEqual({
      kind: "postgres",
      url: REAL,
    });
  });

  it("falls back to the on-disk embedded database in development", () => {
    expect(resolveDatabaseTarget({})).toEqual({
      kind: "pglite",
      dataDir: "./data/pg",
    });
  });

  it("test mode never reads DATABASE_URL", () => {
    // Tests must not touch a real database by accident, whatever .env says.
    expect(resolveDatabaseTarget({ TEST_MODE: "1", DATABASE_URL: REAL })).toEqual({
      kind: "pglite",
      dataDir: "memory://",
    });
  });

  it("test mode uses TEST_DATABASE_URL when it is named explicitly", () => {
    expect(
      resolveDatabaseTarget({
        TEST_MODE: "1",
        DATABASE_URL: REAL,
        TEST_DATABASE_URL: TEST,
      }),
    ).toEqual({ kind: "postgres", url: TEST });
  });

  it("TEST_DATABASE_URL is ignored outside test mode", () => {
    expect(resolveDatabaseTarget({ TEST_DATABASE_URL: TEST })).toEqual({
      kind: "pglite",
      dataDir: "./data/pg",
    });
    expect(
      resolveDatabaseTarget({ DATABASE_URL: REAL, TEST_DATABASE_URL: TEST }),
    ).toEqual({ kind: "postgres", url: REAL });
  });

  it("rejects a URL that is not Postgres, naming the variable", () => {
    expect(() => resolveDatabaseTarget({ DATABASE_URL: "sqlite:./x.db" })).toThrow(
      /DATABASE_URL must be a postgres:\/\//,
    );
    expect(() =>
      resolveDatabaseTarget({ TEST_MODE: "1", TEST_DATABASE_URL: "mysql://x" }),
    ).toThrow(/TEST_DATABASE_URL must be a postgres:\/\//);
  });
});
