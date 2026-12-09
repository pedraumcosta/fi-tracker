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
//   - mentions `user_id` or `userId` after the table (in a join, a `where`
//     or a `set`), or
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
      // What is checked is the statement's own text and nothing else:
      //   - from the table (`.from(schema.x)`) to the statement's `;`, which
      //     is where a filter can be: the joins, the `where`, the `set`;
      //   - the comment lines directly above the line the statement starts
      //     on. It starts at the nearest `db` or `tx` before the table.
      // A user id selected as a column, or one in an earlier statement, does
      // not count.
      const end = text.indexOf(";", match.index);
      const body = text.slice(match.index, end === -1 ? text.length : end);
      const handles = [...text.matchAll(/\b(db|tx)\b(?=\s*\.)/g)].filter(
        (h) => h.index < match.index,
      );
      const chainStart = handles.at(-1)?.index ?? match.index;
      const above = text.slice(0, chainStart).split("\n").slice(0, -1);
      const comments: string[] = [];
      while (above.length > 0 && above.at(-1)!.trim().startsWith("//")) {
        comments.push(above.pop()!);
      }
      const explained = comments.some((c) => c.includes("tenant-scope:"));
      if (explained || /\buser_id\b|\buserId\b/.test(body)) continue;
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
