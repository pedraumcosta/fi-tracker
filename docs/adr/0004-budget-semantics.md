# ADR 0004: Budget semantics

**Status:** accepted · **Date:** 2026-12-08

## Context

`TASK.md` fixes some rules for budgets and leaves others open. Established products make
different choices on several of them (see `docs/budgets/research.md`). This record states the
rules we implement and why, so they are decided once and not rediscovered in code review.

## Decision

| Topic | Rule | Reason |
|---|---|---|
| What a budget is | One standing monthly limit per user and category | The ticket asks for "a monthly limit per category"; nothing asks for different limits per month |
| Monthly reset | Spent is computed from this month's transactions at read time; nothing is stored per month | "Budgets reset every month" is then true by construction, with no job to run or to fail |
| Month boundary | UTC calendar month, half-open range | The app has no user time zone and already uses UTC months for the scan quota (`monthStart` in `src/server/ai-usage.server.ts`) |
| What counts as spent | Sum of absolute values of negative amounts | The ticket: "only spending counts — income/refunds don't reduce the spent amount". Same definition as the dashboard |
| Refunds | Ignored | Required by the ticket, although most products net refunds |
| Uncategorized spending | Counts toward no budget | Budgets are per category |
| Parent categories | Spent includes every descendant, at any depth | Required by the ticket; categories can nest more than one level |
| Parent and child both budgeted | Allowed; each counts its own subtree independently | Simplest rule that satisfies the ticket; no pooling or validation between the two |
| Left | `limit - spent`; may be negative | Shows the overshoot directly |
| States | `ok` below 90%; `warning` from 90% up to and including 100%; `over` only when spent exceeds the limit | The ticket requires a clear over-budget state. The warning is an addition; 90% is the one documented threshold found in prior art |
| Rollover | None | Not in the ticket |
| Currency | Amounts are summed across the user's accounts regardless of currency | Matches the dashboard today; fixing it is a separate product decision |
| Plan cap | Free: 3 budgets; Pro: unlimited. Only creation is blocked above the cap | From the ticket. After a downgrade existing budgets are kept, as `checkAccountLimit` does for accounts |
| Changing the limit | Applies immediately to the current month | There is no per-month history to preserve |

## Consequences

- Past months cannot be shown with the limit that applied at the time. If budget history is
  wanted later, a per-month table can be added without changing the current one.
- A user far from UTC sees the month roll over a few hours early or late.
- A user with accounts in several currencies gets a mixed total, as on the dashboard.
- A refund lowers a user's real spending but not the budget's spent amount. This follows the
  ticket and should be visible in the product wording ("spent", not "net").
- Budgeting a parent and a child means the same expense appears in both, and each can alert.

## When to revisit

Per-user time zones, per-currency budgets, rollover or history would each change a row in the
table above and should come with their own decision record.
