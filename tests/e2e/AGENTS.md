# Working in `tests/e2e/` (Playwright)

Every user-facing feature has end-to-end tests here: the happy path, the error paths (validation,
empty states, another user's data, the server failing) and the edge cases.

## How the run works

- `pnpm run test:e2e` builds the app and starts the Node app and the budgets service against a
  Postgres database created for the run and dropped after it (`scripts/e2e-server.mjs`). Do not
  start servers yourself; ports 3000 and 8787 must be free.
- Tests run in parallel. Each test gets its own user from the `signedInUser` fixture
  (`tests/e2e/fixtures.ts`), with default categories, rules and a "Main" account. Use
  `unauthUser` when the test drives the login page itself. Never share state between tests.
- `tests/e2e/setup.spec.ts` runs first and alone: it needs a database with no users.
- The browser runs west of UTC on purpose, so a date shown a day early fails a test.
- Budget alert emails are captured, not sent; read them from the service's test-only
  `GET /test/emails` (see `tests/e2e/budgets.spec.ts`).

## Writing a test

- Import `test` and `expect` from `./fixtures`.
- Find elements the way a user does: `getByRole`, `getByLabel`. Use `getByTestId` where the page
  already has one. Scope a text match to the part of the page you mean (`main`, a dialog, a row):
  an unscoped `getByText` also matches an option in a dialog that is closing.
- **Every assertion retries**: `await expect(locator).toHaveText(…)`, `toHaveCount(…)`,
  `expect.poll(…)`. Do not read a value once and assert on it.
- **Wait for a condition, never for time.** `page.waitForTimeout` fails the gate
  (`tests/e2e-conventions.test.ts`).
- Do not branch on what the page shows. Set up the state, then assert it.
- After writing or changing a test, run it 30 times:
  `pnpm run test:e2e:repeat tests/e2e/<file>.spec.ts -g "<name>"`.

## When a test fails

Follow `.claude/skills/fix-e2e-failure/SKILL.md`. In short: read
`test-results/<test>/error-context.md` (the page at the moment of failure) before you change
anything, and find the cause; the server logs of the run are in `e2e-logs/servers.log`.
