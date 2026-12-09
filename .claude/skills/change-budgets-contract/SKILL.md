---
name: change-budgets-contract
description: Use when the budgets service's HTTP answers change - a new or renamed error code in errors.py, a field added to or removed from schemas.py, a new budget state or plan, a changed limit bound. Covers regenerating contract.json and what the Node app must learn.
---

# Change the HTTP contract of the budgets service

The contract between the Node app and the budgets service is the file
`services/budgets/contract.json`. It is generated from the service's code, and a test on each
side fails when that side disagrees with it.

## Steps

1. **Change the service**: `services/budgets/src/budgets_service/errors.py` (error codes) or
   `schemas.py` (response fields), with its tests.
2. **Regenerate the contract.** From `services/budgets/`:
   `uv run python -m budgets_service.contract`. Do not edit `contract.json` by hand.
3. **Ask the Node side what it is missing**: from the root,
   `pnpm exec vitest run tests/budgets-contract.test.ts`. Each failure names one thing to add.
4. **Teach the Node app**, as the failures say:
   - constants and types in `src/lib/budgets-contract.ts`;
   - the response schemas in `src/server/budgets-client.server.ts`;
   - for a new error code, a message: the `ERROR_MESSAGES` table in
     `src/routes/_authed/budgets.tsx` needs an entry for every code (the type checker says so),
     with its text in `messages/en.json` and `pnpm run i18n:compile`.
5. **Cover the new behaviour** in `tests/e2e/budgets.spec.ts` if a user can see it.

## Done when

- `git diff services/budgets/contract.json` shows only the change you meant.
- `pnpm run check` passes.
