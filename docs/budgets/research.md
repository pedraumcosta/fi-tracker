# Research: monthly category budgets

Two questions were researched before planning: how established products and open-source tools
implement category budgets, and what the existing codebase already decides for us.

Evidence labels: **V** = read on the primary page, **S** = search snippet of an official page that
could not be opened, **3P** = third-party source, **U** = not found. Numbers refer to the source
list at the end.

## 1. Prior art

| Product | Data model | Parent / child | What counts as spent | Reset and rollover | Over-budget signal | Alerts |
|---|---|---|---|---|---|---|
| YNAB | Per month; assigned amount resets to 0 (V1) | U | Net of refunds (S3) | Positive balance carries over; overspending is deducted next month (V1) | Red when spending exceeds available (V4, V5) | Phone notification, no email (V6) |
| Monarch | U | Group budget as alternative to category budgets (V8, S9) | Net of returns; transfers excluded (S10) | Optional rollover (S11) | Bar turns yellow near the limit (V12) | "Budget exceeded" toggle; channel and dedupe undocumented (V12) |
| Copilot | Same amount every month, or per-month overrides (V13) | Group has its own budget and absorbs child overages (V14) | Transfers excluded (S15) | Per-category rollover (S16) | Pace based: green, yellow/orange, red (V17) | None for budgets (V18) |
| Lunch Money | Per period, with copy-forward (V19) | Unset group budget is the sum of its children (V20) | Categories can be excluded from budget (V20, V21) | Monthly default; rollover off by default (V20) | U | Android on-device only (V22) |
| Simplifi | Planned spending per month (V24) | Top-level category once; children then blocked (V24) | Transfers and card payments excluded (V24) | Optional rollover (V24) | U | Email, push, in-app; thresholds configurable (V25) |
| Rocket Money | — | — | — | — | — | Free tier limits budget categories; Premium is unlimited (S26, 3P) |
| Actual | Row per month and category (`zero_budgets`, `reflect_budgets`) (V27, V28) | Categories only; groups are organisational (V29) | Net: returns go back to the category (V30) | Envelope mode rolls over; tracking mode does not (V31, V32) | Red when overspent (V32) | None found |
| Firefly III | `budgets` + `budget_limits(start_date, end_date, amount)` (V33, V34) | Budgets separate from categories (V35) | Withdrawals only; income cannot raise a budget (V35) | Set per period (V35) | U | None found |
| Sure (Maybe fork) | `budgets` per period + `budget_categories`, unique on budget and category (V36) | Parent = children plus reserve (V37) | `expense - refund`, floored at 0 (V38) | Calendar month or custom start day (V38) | Near limit at 90%, over when available is negative (V37) | U |

### What the market agrees on

- Red means over budget everywhere. A warning state before the limit is common; only Sure states a
  number (90%).
- Transfers never count. Most products net refunds against spending; Firefly III counts
  withdrawals only.
- Rollover is opt-in almost everywhere.
- Budget alerts are rare and thinly documented. No vendor documents how alerts are deduplicated.
- Capping the number of budgets on a free tier is unusual; Rocket Money is the one example found.

### Where we deliberately differ, and why

| Topic | Market norm | Our choice | Reason |
|---|---|---|---|
| Refunds | Net against spending | Ignored | `TASK.md`: "income/refunds don't reduce the spent amount" |
| Data model | Row per category per month | Standing limit, month computed at read time | Meets "resets every month" with no reset job and no history to migrate |
| Parent and child budgets | Either/or, or pooled | Both allowed, counted independently | Simplest rule that satisfies "parent includes subcategories" |
| Rollover | Optional | None | Not in the ticket |
| Alerts | Rare | Email, once per budget per month | Required by the ticket |

## 2. Engineering pattern for "at most one email per budget per month"

- Keep a ledger row with a unique key and insert it with `INSERT ... ON CONFLICT DO NOTHING
  RETURNING`. Send only when a row comes back. Postgres documents that `DO NOTHING` skips the
  insert and `RETURNING` yields only rows actually inserted (V40).
- The ledger key should not depend on the budget row id, otherwise deleting and recreating a
  budget in the same month would send a second email.
- Changing the limit mid-month must not clear the ledger row.
- A relay that sends after commit may run twice, so the consumer must be idempotent (V41). Passing
  the same key to the email provider on retries gives a second line of defence (V42).

The codebase already uses this pattern for Stripe webhooks (`processStripeEvent` in
`src/server/billing.server.ts`).

## 3. What the existing code already decides

| Finding | Where | Consequence for budgets |
|---|---|---|
| Expenses are negative `amount_minor`; spending is `SUM(ABS(...))` over negatives | `src/server/analytics.server.ts` | Same definition of "spent" |
| Categories nest to any depth | `deleteCategory` in `src/server/categories.functions.ts` | Rollup needs a recursive query |
| Calendar months are UTC; there is no user timezone | `monthStart` in `src/server/ai-usage.server.ts` | Budgets use UTC months; documented limitation |
| Account deletion removes child tables by hand, no cascades | `hardDeleteUser` in `src/server/compliance.server.ts` | Budgets must be deleted there, before categories |
| Export lists every user table explicitly | `collectUserExport`, `buildExportZip` | Budgets must be added |
| Category delete cleans up dependants by hand | `deleteCategory` | Budgets on deleted categories must be removed |
| Plan limits block creation and never delete on downgrade | `checkAccountLimit` in `src/server/billing.server.ts` | Same rule for the 3-budget cap |
| Transactions are written in several places (manual, import, receipt, recategorize, category reassign) | `src/server/*.functions.ts` | The over-budget check cannot hang off one handler |
| Email has console, test and resend providers; tests read captured mail | `src/server/email.ts`, `src/routes/test-emails.ts` | The alert email needs the same three modes |
| Request id is generated or adopted per request | `src/server/observability.server.ts` | Forward it to the Python service for tracing |

### Open findings to verify

- Receipt-scanned transactions appear to be stored with a positive amount
  (`amount_minor: data.totalMinor` in `src/server/receipts.functions.ts`). If confirmed, they count
  as income today and would not count toward budgets. To be verified and raised, not fixed silently.
- Accounts carry a currency, but the dashboard sums across accounts. Budgets follow the same
  behaviour for now.

## 4. Feasibility spike: Python sharing the embedded database

The app uses an in-process PGlite database in development and tests. A Python service needs to
reach the same data.

- `@electric-sql/pglite-socket@0.2.7` is the release whose peer dependency matches the repo's
  PGlite 0.5.4.
- Spike: a Node process served PGlite on a local port while eight concurrent `psycopg`
  transactions inserted rows and ran a recursive query. In-process queries from Node kept running
  and saw the committed rows. `ON CONFLICT DO NOTHING RETURNING` behaved as on regular Postgres.
- Not yet tested: behaviour under the full parallel Playwright suite. That is the first thing to
  confirm when the integration is built.

**Update.** That confirmation failed. With Node and Python using the database at the same time,
a Node write was lost inside a Python transaction, and with Node routed through the socket too,
one end-to-end test failed on a statement crossed between connections. The first spike above
did not catch this because its in-process queries were reads and it never held a transaction
open across a Node write. The budgets service now runs against a real Postgres; see
[ADR 0005](../adr/0005-real-postgres-for-the-budgets-service.md).

## Sources

1. https://support.ynab.com/en_us/when-the-month-rolls-over-a-guide-rkyyd6qC9.md
2. https://api.ynab.com/
3. https://support.ynab.com/en_us/credit-card-refunds-and-returns-H1J7qDWkj.md
4. https://support.ynab.com/en_us/progress-bars-a-guide-SkDEhot09.md
5. https://support.ynab.com/en_us/colors-and-icons-in-your-plan-HJQv_XHko.md
6. https://support.ynab.com/en_us/managing-notifications-a-guide-HySdCwtCc.md
7. https://www.asianefficiency.com/technology/copilot-money-vs-monarch-vs-ynab/
8. https://www.monarch.com/blog/group-level-budgeting
9. https://help.monarch.com/hc/en-us/articles/18345219809940-Group-Budgeting
10. https://help.monarch.com/hc/en-us/articles/360048883631-Budget
11. https://help.monarch.com/hc/en-us/articles/4411119762196-Rollover-Budgets
12. https://www.monarch.com/blog/budgeting/how-to-make-a-budget-and-stick-to-it
13. https://help.copilot.money/en/articles/6206293-editing-budgets-by-month
14. https://help.copilot.money/en/articles/3767655-groups-of-categories
15. https://help.copilot.money/en/articles/3971267-transaction-types
16. https://help.copilot.money/en/articles/3790828-budget-rollovers
17. https://help.copilot.money/en/articles/9504513-categories-tab-overview
18. https://help.copilot.money/en/articles/10671399-notifications
19. https://support.lunchmoney.app/guides/budgeting/step-4-budgeting.md
20. https://support.lunchmoney.app/guides/budgeting/step-2-setting-up-your-budget.md
21. https://support.lunchmoney.app/setup/categories/category-properties.md
22. https://lunchmoney.app/blog/2026-02-10-community-newsletter
23. https://lunchmoney.app/pricing
24. https://support.simplifi.quicken.com/en/articles/4212702-understanding-your-spending-plan
25. https://support.simplifi.quicken.com/en/articles/4720196-managing-notifications-in-quicken-simplifi
26. https://framer.rocketmoney.com/faq
27. https://github.com/actualbudget/actual/blob/master/packages/loot-core/src/server/budget/actions.ts
28. https://actualpy.readthedocs.io/en/latest/API-reference/models/
29. https://actualbudget.org/docs/budgeting/categories/
30. https://actualbudget.org/docs/budgeting/returns-and-reimbursements/
31. https://actualbudget.org/docs/budgeting/
32. https://actualbudget.org/docs/getting-started/tracking-budget/
33. https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/app/Models/BudgetLimit.php
34. https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/app/Models/AutoBudget.php
35. https://raw.githubusercontent.com/firefly-iii/docs/main/docs/docs/explanation/financial-concepts/budgets.md
36. https://raw.githubusercontent.com/we-promise/sure/main/db/schema.rb
37. https://raw.githubusercontent.com/we-promise/sure/main/app/models/budget_category.rb
38. https://raw.githubusercontent.com/we-promise/sure/main/app/models/budget.rb
39. https://community.simplifimoney.com/discussion/11453/rollover-spending-notifications
40. https://www.postgresql.org/docs/current/sql-insert.html
41. https://microservices.io/patterns/data/transactional-outbox.html
42. https://stripe.com/blog/idempotency
