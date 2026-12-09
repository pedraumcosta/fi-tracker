import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A guard for the Node app's queries, not a test of behaviour.
//
// Every table with a `user_id` column holds one user's data. A query that
// reads, updates or deletes such a table must filter by the user in the same
// statement (src/server/ownership.server.ts states the rule). Three defects
// of this kind were in the baseline and a fourth was found by this guard.
//
// The guard reads the source. A statement passes when it:
//   - mentions `user_id` or `userId` (a filter or an owner check), or
//   - has a comment directly above it that starts with `tenant-scope:` and
//     says why it needs no filter of its own, for example:
//       // tenant-scope: `whereClause` is built from the user id above
//       // tenant-scope: system job, all users on purpose
//
// It cannot prove the filter is right; it makes a missing one a decision
// that someone wrote down and a reviewer can read.

const ROOT = process.cwd();
const SOURCE_DIRS = ["src/server", "src/routes", "src/lib", "src/db"];
const QUERY = /\.(from|update|delete)\(\s*schema\.(\w+)\s*\)/g;

/** Tables in src/db/schema.ts that have a `user_id` column. */
function userOwnedTables(): Set<string> {
  const schema = readFileSync(join(ROOT, "src/db/schema.ts"), "utf8");
  const starts = [...schema.matchAll(/export const (\w+) = pgTable\(/g)];
  const owned = new Set<string>();
  starts.forEach((m, i) => {
    const body = schema.slice(m.index, starts[i + 1]?.index ?? schema.length);
    if (/\buser_id\s*:/.test(body)) owned.add(m[1]);
  });
  return owned;
}

function sourceFiles(): string[] {
  return SOURCE_DIRS.flatMap((dir) =>
    (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(dir, name)),
  );
}

interface Finding {
  where: string;
  statement: string;
}

function unscopedQueries(): { checked: number; findings: Finding[] } {
  const owned = userOwnedTables();
  const findings: Finding[] = [];
  let checked = 0;
  for (const rel of sourceFiles()) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    for (const match of text.matchAll(QUERY)) {
      if (!owned.has(match[2])) continue;
      checked++;
      // The statement ends at its own `;`. It starts on the nearest line
      // above that ends with `db` (`const rows = await db`), and the comment
      // lines directly above that line belong to it.
      const end = text.indexOf(";", match.index);
      const before = text.slice(0, match.index).split("\n");
      let first = before.length - 1;
      while (first > 0 && !/\bdb\s*$/.test(before[first])) first--;
      let comment = first;
      while (comment > 0 && before[comment - 1].trim().startsWith("//")) comment--;
      const statement =
        before.slice(comment).join("\n") +
        text.slice(match.index, end === -1 ? text.length : end);
      if (/\buser_id\b|\buserId\b|tenant-scope:/.test(statement)) continue;
      const line = text.slice(0, match.index).split("\n").length;
      findings.push({
        where: `${rel}:${line}`,
        statement: `.${match[1]}(schema.${match[2]})`,
      });
    }
  }
  return { checked, findings };
}

describe("queries on user-owned tables", () => {
  it("finds the user-owned tables in the schema", () => {
    const owned = userOwnedTables();
    for (const table of ["transactions", "categories", "receipts", "budgets"]) {
      expect(owned.has(table), table).toBe(true);
    }
    expect(owned.has("users")).toBe(false);
  });

  it("each one filters by user, or says why it does not", () => {
    const { checked, findings } = unscopedQueries();
    // The scan is working: the app has well over a hundred such queries.
    expect(checked).toBeGreaterThan(100);
    expect(
      findings.map((f) => `${f.where} ${f.statement}`),
      "Add a user_id filter to the statement, or a `// tenant-scope: <reason>` comment directly above it",
    ).toEqual([]);
  });
});
