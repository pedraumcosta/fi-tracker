# Glossary

The language of the budgets feature. Terms from the rest of the app are listed only where budgets
depend on their exact meaning.

## Budget

A monthly **limit** that a user sets on one of their categories. A user has at most one budget per
category. A budget is standing: it applies to every **budget month** until it is changed or removed.

_Avoid_: envelope, plan, target.

## Limit

The amount a user allows themselves to spend in a budget's category in one **budget month**.
Always greater than zero.

_Avoid_: cap (reserved for the plan's budget cap), allowance.

## Spending

Transactions with a negative amount. Income and refunds are not spending and never reduce it.

_Avoid_: expenses, outflow.

## Spent

The total **spending** in a **budget month** in the budget's category and all of its
subcategories, at any depth. Only the transaction's own category counts; the categories of
receipt items do not.

_Avoid_: used, consumed, net spent.

## Left

**Limit** minus **spent**. Negative when the budget is **over budget**.

_Avoid_: remaining, available, balance.

## Near limit

A budget whose **spent** has reached 90% of its **limit** but does not exceed it.

_Avoid_: warning, at risk.

## Over budget

A budget whose **spent** is greater than its **limit**. Spent equal to the limit is **near
limit**, not over budget.

_Avoid_: exceeded, overspent, blown.

## Budget month

The calendar month, in UTC, that a budget is measured against. **Spent** starts from zero in each
new budget month; nothing carries over.

_Avoid_: period, cycle.

## Budget alert

The email sent when a budget becomes **over budget**. At most one per budget per **budget
month**, sent only to a verified email address.

_Avoid_: notification, warning email.

## Budget cap

The number of budgets a user's plan allows: three on Free, unlimited on Pro. The cap only blocks
creating a new budget; existing budgets above the cap keep working.

_Avoid_: limit (reserved for a budget's limit), quota.

## Subcategory

A category that has a parent category. Nesting can be more than one level deep.

_Avoid_: child category, sub-category.
