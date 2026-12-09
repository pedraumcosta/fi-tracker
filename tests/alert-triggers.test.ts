import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ALERT_TRIGGERS,
  checkBudgetAlertsAfter,
  type AlertTrigger,
} from "#/server/alert-triggers.server";

const TRIGGERS = Object.keys(ALERT_TRIGGERS) as AlertTrigger[];
const CHECKED = TRIGGERS.filter((t) => ALERT_TRIGGERS[t] === "check");
const SKIPPED = TRIGGERS.filter((t) => ALERT_TRIGGERS[t] === "skip");

describe("checkBudgetAlertsAfter", () => {
  it.each(CHECKED)("runs the alert check after %s", async (trigger) => {
    const notify = vi.fn(async () => {});
    await checkBudgetAlertsAfter("user-1", trigger, notify);
    expect(notify).toHaveBeenCalledExactlyOnceWith("user-1");
  });

  it.each(SKIPPED)("does not run it after %s, which can only lower spending", async (trigger) => {
    const notify = vi.fn(async () => {});
    await checkBudgetAlertsAfter("user-1", trigger, notify);
    expect(notify).not.toHaveBeenCalled();
  });

  it("knows the changes that can and cannot raise spending", () => {
    expect(CHECKED.sort()).toEqual(
      [
        "category_deleted_with_reassignment",
        "category_updated",
        "email_verified",
        "receipt_saved",
        "rule_applied",
        "transaction_created",
        "transaction_updated",
        "transactions_imported",
        "transactions_recategorized",
      ].sort(),
    );
    expect(SKIPPED.sort()).toEqual(
      ["category_deleted", "import_batch_deleted", "transaction_deleted"].sort(),
    );
  });
});

// --- The guard ---------------------------------------------------------
//
// A write that can change what a budget counts must report itself. This is a
// static check of the source: handlers live inside server functions and
// cannot be called from a unit test, and a forgotten report is silent (the
// only symptom is a missing email). It replaces a written rule in CLAUDE.md.

const SRC = path.resolve(__dirname, "../src");

/** insert/update/delete on transactions; update/delete on categories. A new
 * category has no transactions, so creating one cannot change spending. */
const TRACKED_WRITE =
  /\.(?:insert|update|delete)\(\s*schema\.transactions\s*\)|\.(?:update|delete)\(\s*schema\.categories\s*\)/;

/** Writes that are covered elsewhere, each with the reason. */
const EXEMPT: Record<string, string> = {
  "server/compliance.server.ts":
    "Account hard delete: the user and their budgets are deleted in the same transaction.",
  "server/categories.server.ts":
    "deleteCategoryForUser runs inside a database transaction; its only caller, deleteCategory in categories.functions.ts, reports after the commit.",
};

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "paraglide" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** Split a file into its top-level declarations: one server function, one
 * helper. A report must sit in the same declaration as the write. */
function declarations(text: string): string[] {
  return text.split(/^(?=export |async function |function |const \w+ = )/m);
}

describe("every write that can change spending reports to the alert triggers", () => {
  const files = sourceFiles(SRC).map((full) => ({
    rel: path.relative(SRC, full).split(path.sep).join("/"),
    text: fs.readFileSync(full, "utf8"),
  }));

  it("finds the writes it is meant to guard", () => {
    const withWrites = files.filter((f) => TRACKED_WRITE.test(f.text)).map((f) => f.rel);
    // If this list changes, a write path was added or removed: check that it
    // reports, then update the list.
    expect(withWrites.sort()).toEqual(
      [
        "server/categories.functions.ts",
        "server/categories.server.ts",
        "server/categorization.functions.ts",
        "server/compliance.server.ts",
        "server/imports.functions.ts",
        "server/receipts.functions.ts",
        "server/transactions.functions.ts",
      ].sort(),
    );
  });

  it("has a report in every declaration that writes", () => {
    const unreported: string[] = [];
    for (const file of files) {
      if (file.rel in EXEMPT) continue;
      for (const block of declarations(file.text)) {
        if (TRACKED_WRITE.test(block) && !block.includes("checkBudgetAlertsAfter(")) {
          unreported.push(`${file.rel}: ${block.split("\n")[0].slice(0, 80)}`);
        }
      }
    }
    expect(unreported).toEqual([]);
  });

  it("keeps the exemptions honest", () => {
    for (const rel of Object.keys(EXEMPT)) {
      const file = files.find((f) => f.rel === rel);
      expect(file, `${rel} is exempt but does not exist`).toBeDefined();
      expect(TRACKED_WRITE.test(file!.text), `${rel} is exempt but has no tracked write`).toBe(
        true,
      );
    }
  });

  it("lets only the alert triggers module call the transport", () => {
    const callers = files
      .filter((f) => /\bnotifyBudgetsChanged\b/.test(f.text))
      .map((f) => f.rel);
    expect(callers.sort()).toEqual(
      ["server/alert-triggers.server.ts", "server/budgets-client.server.ts"].sort(),
    );
  });

  it("uses every trigger it defines", () => {
    const callSites = files
      .filter((f) => f.rel !== "server/alert-triggers.server.ts")
      .map((f) => f.text)
      .join("\n");
    expect(TRIGGERS.filter((t) => !callSites.includes(`"${t}"`))).toEqual([]);
  });
});
