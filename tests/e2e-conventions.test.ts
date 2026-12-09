import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A guard for the end-to-end tests, not a test of the app.
//
// A fixed pause passes on a fast machine and fails on a slow one. Both pauses
// this repository once had were hiding a missing wait for a real condition.
// Wait for the condition with a retrying assertion:
//   await expect(locator).toBeVisible() / toHaveText() / toHaveCount()
//   await expect.poll(() => value).toBe(...)

const E2E_DIR = join(process.cwd(), "tests", "e2e");
const FIXED_PAUSE = /\bwaitForTimeout\s*\(/;

describe("end-to-end test conventions", () => {
  it("no test pauses for a fixed time", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(E2E_DIR, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx|mjs)$/.test(name)) continue;
      const lines = readFileSync(join(E2E_DIR, name), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (FIXED_PAUSE.test(line)) offenders.push(`tests/e2e/${name}:${i + 1}`);
      });
    }
    expect(
      offenders,
      "Replace page.waitForTimeout() with a retrying assertion on what the test waits for",
    ).toEqual([]);
  });
});
