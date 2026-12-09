# ADR 0002: Over-budget alerts are event-driven and sent inside the ledger transaction

**Status:** accepted · **Date:** 2026-12-08

## Context

`TASK.md` requires an email when a user goes over a budget, at most one per budget per month.

Two things make this harder than it looks:

- Spending changes in many places: manual transactions, CSV import, receipt scans,
  recategorization, and category moves or deletions. Budget changes matter too: creating a budget
  that is already exceeded, or lowering a limit below what was spent.
- Sending email is an external call that can fail, and it cannot be rolled back.

The app has no job queue. Its only background mechanism is an in-process hourly loop used for
compliance clean-up.

## Options considered

| Option | Summary | Outcome |
|---|---|---|
| A. Event-driven, send inside the ledger transaction | Evaluate after each relevant write; insert the ledger row and send in one transaction; roll back on a failed send | Chosen |
| B. Periodic sweep | A timer evaluates all budgets every N minutes | Rejected: delays the email by up to the interval and adds a background job |
| C. Claim first, send after commit, retry unsent from a timer | Ledger row with a nullable `sent_at`, retried by the hourly loop | Rejected: needs the timer we want to avoid, plus extra state |
| D. Evaluate when budgets are read | Catch up when the user opens the page | Rejected: a read should not send email |

## Decision

1. **One evaluator.** `evaluate_user(user_id)` recomputes the current month for all of the user's
   budgets. It is idempotent and safe to call at any time.
2. **Triggers.** Node calls it after every committed write that can move spending; the Python
   service calls it after a budget is created or its limit changes. Reads never trigger it. There
   is no timer.
3. **Send inside the transaction.** For each budget over its limit:
   - insert the ledger row for `(user, category, month)` with `ON CONFLICT DO NOTHING RETURNING`;
   - if nothing was inserted, an alert exists for this month: stop;
   - otherwise send the email;
   - commit if the send succeeded, roll back if it failed.
4. **Ledger key is the category, not the budget row,** so deleting and recreating a budget in the
   same month cannot send a second email.
5. **Current month only.** Back-dated transactions never send an email.
6. **Verified addresses only.** Without a verified address no ledger row is written. Verifying
   the address is a trigger: the Node app runs the alert check right after it marks the address
   verified, so a budget that is already over emails at once. *(Changed on 2026-12-09. The
   first version left verification out, judging a trigger in the auth flow not worth the
   coupling; the email then waited for the user's next transaction. In review that delay was
   judged worse than one call to the existing notification.)*
7. **The email text lives in the Python service,** in English. This departs from the repo rule
   that user-facing text goes through Paraglide. Letting Node compose and send would keep one
   email setup but would take the send out of the ledger transaction.
8. **Notifications never fail the user's write.** Node sends the notification after its own commit
   and logs any error.

## Consequences

Guaranteed:

- At most one committed ledger row per budget per month, enforced by a unique key.
- Two concurrent evaluations cannot both send: the second insert waits on the unique key until the
  first transaction ends.
- A failed send is retried by the user's next transaction or budget change, with no retry job.

Accepted trade-offs:

- **A duplicate is possible** if the email is sent and the commit then fails. The ledger key is
  passed to the email provider as an idempotency key where supported, to narrow this further.
- **An email can be missed** if a notification is lost or a send fails, and the user makes no
  further transaction or budget change that month. Failures are logged with the request id.
- **A database transaction stays open during the send.** The send has a short timeout to bound it.
- **New code that writes transactions must report the change.** A missed report means late or
  missing alerts. Reports go through one module (`src/server/alert-triggers.server.ts`), which
  lists every trigger and whether it needs a check. A guard test fails when a write to
  transactions or categories has no report, and the end-to-end tests assert the email for every
  trigger that can raise spending.

## When to revisit

If missed alerts show up in practice, or the app gains a job queue, move to an outbox table with a
relay. The ledger key and the evaluator stay the same.
