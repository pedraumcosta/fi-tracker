//
// Budget alert triggers: the one place that knows which changes in this app
// can put a budget over its limit (docs/adr/0002).
//
// Every handler that writes transactions, changes a category, or verifies an
// email address reports what it did with `checkBudgetAlertsAfter`, after its
// own write has committed. This module decides whether that change needs an
// alert check. Changes that can only lower spending are listed too, as
// "skip": the decision is then written down, not implied by a missing call.
//
// tests/alert-triggers.test.ts fails when a write to transactions or
// categories is added without a report.

import { notifyBudgetsChanged } from "#/server/budgets-client.server";

export const ALERT_TRIGGERS = {
  // Spending in the current budget month may have risen.
  transaction_created: "check",
  transaction_updated: "check",
  transactions_imported: "check",
  receipt_saved: "check",
  rule_applied: "check",
  transactions_recategorized: "check",
  // A new parent changes which budgets a category's spending rolls up to.
  category_updated: "check",
  // Reassigned transactions now count toward another category's budget.
  category_deleted_with_reassignment: "check",
  // Alerts go only to verified addresses; a budget may already be over.
  email_verified: "check",

  // These can only lower spending, so they can never cause an alert.
  transaction_deleted: "skip",
  import_batch_deleted: "skip",
  // Its transactions become uncategorized and its own budget is removed.
  category_deleted: "skip",
} as const;

export type AlertTrigger = keyof typeof ALERT_TRIGGERS;

type Notify = (userId: string) => Promise<void>;

/**
 * Report a committed change. Runs the budget alert check when the change can
 * raise spending. Never throws and never fails the caller's write.
 */
export async function checkBudgetAlertsAfter(
  userId: string,
  trigger: AlertTrigger,
  notify: Notify = notifyBudgetsChanged,
): Promise<void> {
  if (ALERT_TRIGGERS[trigger] === "skip") return;
  await notify(userId);
}
