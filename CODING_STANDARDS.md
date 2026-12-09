# Coding standards

Rules for **reviewing** a change. They are judgement calls: a check cannot decide them, so a
reviewer must. Each rule names the defect in this repository that it comes from.

Read this file when you review a diff. While implementing, `AGENTS.md` and the area guides are
enough. The `reviewer` subagent (`.claude/agents/reviewer.md`) reviews against this file.

## Already enforced: do not review by hand

A failing check names the file and the fix. Trust it and spend the review on the rules below.

| Rule | Enforced by |
|---|---|
| React hooks list every value they read | `pnpm run lint` (`react/exhaustive-deps`) |
| A query on a user-owned table filters by user, or says why not | `tests/tenant-scope.test.ts` |
| Code that writes transactions or changes categories reports it | `tests/alert-triggers.test.ts` |
| No fixed pause in an end-to-end test | `tests/e2e-conventions.test.ts` |
| The Node app and the budgets service agree on the HTTP contract | `tests/budgets-contract.test.ts`, `services/budgets/tests/test_contract.py` |
| The Python table definitions match the migrated schema | `services/budgets/tests/test_schema_contract.py` |
| Generated files are not edited by hand; a few commands that are always wrong here are not run | the hooks in `scripts/agent-hooks/` (Claude Code only), tested by `tests/agent-hooks.test.ts` |
| The agent guidance names only paths that exist, and stays short | `scripts/check-agent-docs.mjs` |

## Data access

1. **A `tenant-scope:` comment must be true.** The guard accepts any reason. Read the code the
   comment points at ("built from the user id above") and confirm it.
2. **Check an id from the client before the first write.** A handler that writes, then checks the
   owner and returns an error, has already done the damage. *From: a receipt attached to another
   user's transaction (`7c78fe7`).*
3. **A query whose row order is used has an `ORDER BY` that ends in a unique column.** "The first
   row", a displayed list, a default choice: Postgres returns rows in any order without one.
   *From: the receipt scan's suggested category (`601ff3c`).*
4. **Money is integer minor units and spent is the sum of expenses only.** No floats, no netting
   of income or refunds (`docs/adr/0004`).

## Tests

5. **A bug fix comes with a test that failed before the fix.** The commit message says how it
   failed. A fix whose test never failed is a guess. *From: a retry added to a failing test that
   changed nothing (`de93e87`).*
6. **An end-to-end assertion retries.** `await expect(locator).toHaveText(…)`, not
   `expect(await locator.textContent()).toBe(…)`. A value read once races the page.
7. **A test does not branch on what the page shows.** `if (await x.isVisible())` hides a failure
   in the branch that did not run. Set up the state the test needs, then assert it.
8. **A locator is scoped to the part of the page it means.** `page.getByText("Groceries")` also
   matches an option in a closing dialog; scope to `main`, a dialog or a row. *From: `3a6887a`.*
9. **A new or changed end-to-end test passed `pnpm run test:e2e:repeat`.** One green run does not
   show a test is stable; the flaky tests here failed 1 run in 15 to 60.

## Design

10. **Budget behaviour lives in the Python service.** A limit, a state, the cap or an alert rule
    computed in TypeScript is in the wrong place (`docs/adr/0001`).
11. **A value both processes need has one owner.** The other side reads it through the contract
    or the HTTP API; it does not keep its own copy. *From: the budget cap read from the
    environment in two places (`bb3c72c`).*
12. **A decision in a React component that can be a pure function is one.** It then has unit
    tests (`src/lib/budgets-view.ts` is the model).
13. **A new seam needs two real users.** Do not add an interface, an option or a layer for a
    variation that does not exist yet.

## Writing

14. **Comments say why, not what, and not how the change came about.** No session history, no
    "previously", no discarded alternatives. That belongs in the commit message.
15. **User-facing text goes through Paraglide messages** (`messages/en.json`). A hardcoded English
    string in a component is a defect.
16. **A decision that would surprise the next reader gets an ADR** (`docs/adr/`), and a term that
    was argued about goes into `GLOSSARY.md`.
