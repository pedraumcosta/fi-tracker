---
name: fix-e2e-failure
description: Use when a Playwright end-to-end test fails - in pnpm run check, in CI, always or only sometimes (a flaky test). Covers where the evidence is, how to reproduce a rare failure, and how to tell a test defect from an app defect. Read it before changing the test.
---

# Fix a failing end-to-end test

A failing test is evidence about the app or about the test. The fix comes after you know which.
In this repository, two of the five tests that failed "sometimes" were pointing at a real defect
in the app.

## Steps

1. **Read the page as it was.** `test-results/<test>/error-context.md` is a snapshot of the page
   at the moment of failure. Compare it with what the test expected: a wrong value on the page
   is an app question; the right value arriving late is a test question.
   - For a CI failure, download the run's `e2e-failure` artifact; it has the same files.
2. **Read the rest of the evidence if the snapshot does not settle it.**
   - `pnpm exec playwright show-trace test-results/<test>/trace.zip`: every action and request.
   - `e2e-logs/servers.log`: what the Node app and the budgets service logged in that run.
3. **Reproduce it.** `pnpm run test:e2e:repeat tests/e2e/<file>.spec.ts -g "<name>"` runs it 30
   times. Note how often it fails; you need that number to know the fix worked.
4. **State the cause in one sentence before you edit**, and say what you would expect to see if
   it were true. Check that against the evidence. If you cannot state it, you are not done with
   steps 1 to 3.
5. **Fix the cause.**
   - App defect: write a test that fails every time for that defect, then fix the app.
   - Test defect: wait for the condition the test needs (a retrying assertion), scope the
     locator, or set up the state the test assumed.
   - A retry, a longer timeout or a fixed pause is never the fix.
6. **Run the repeat command again**, at least as many runs as it took to see the failure three
   times before.

## Done when

- You can say why it failed, and the evidence agrees.
- The repeat run is clean, and `pnpm run check` passes.
- If the app had a defect, `docs/budgets/notes.md` lists it under the existing defects fixed.
