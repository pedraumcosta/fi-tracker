# Notes: monthly category budgets

What was built, the decisions behind it, what it does not do, and what was found in the existing
code on the way. The detail is in `docs/adr/` and `docs/budgets/plan.md`; this file is the
summary to read first.

## What was built

- A **Budgets page** in the app: add, change and remove a monthly limit per category; limit,
  spent and left for the current month; a near-limit state from 90% and a clear over-budget
  state.
- A **Python budgets service** (`services/budgets`: FastAPI, SQLAlchemy Core, psycopg 3) that
  owns all budget behaviour: the rules, the spend calculation, the plan cap, the alert and its
  email.
- The **Node app as a thin proxy**: server functions check the session, then call the service
  with a 60-second signed token. Node keeps what must run in its own transactions: data export,
  account deletion and category clean-up.
- **One email** when a budget goes over, at most once per budget per month.
- **Free plan: 3 budgets. Pro: unlimited.**
- **Two read-only MCP tools** on the Python service, `list_budgets` and `get_budget_status`,
  for an AI assistant to read a user's budgets. Not part of the ticket; added last.
- Tooling: `pnpm run dev` and `pnpm run check` run both processes; a Dockerfile for the service;
  a compose file for the whole stack; CI with Postgres and `uv`.

## Design decisions

| Decision | Why | Record |
|---|---|---|
| Budget behaviour in a separate Python service, Node only proxies | The brief requires Python. Rewriting the app was out of scope, so the new feature is the Python part, behind a narrow authenticated boundary | ADR 0001 |
| Drizzle stays the only migration tool; Python declares matching tables | One owner per schema. A contract test fails when the two differ | ADR 0001 |
| The user id comes only from the signed token | The service cannot be asked for another user's data, even by a bug in the Node app's request building | ADR 0001 |
| Standing limit; spent computed at read time | "Resets every month" is true by construction. No job to run or to fail | ADR 0004 |
| Spent = sum of absolute values of negative amounts, sub-categories at any depth | The ticket's wording. Refunds and income are ignored, unlike most products | ADR 0004 |
| Over only when spent exceeds the limit; near limit from 90% | Spending exactly the limit is not over budget | ADR 0004 |
| Alerts are event-driven; no timer | Spending changes only when the Node app writes. A timer adds a second path to keep correct, for no extra coverage | ADR 0002 |
| Ledger row and email send in one database transaction | The unique key gives "at most one"; rolling back on a failed send means a failure is retried at the next change, not lost | ADR 0002 |
| Emails only to verified addresses | Same rule as the rest of the app's email | ADR 0002 |
| Reads never send email | Opening a page must have no side effects | ADR 0002 |
| Downgrade keeps existing budgets; only adding is blocked | Never delete user data because a plan changed. Same as the accounts limit | ADR 0004 |
| MCP tools in the Python service, read-only, with their own token; not mounted in production | Budget behaviour lives in Python, and the Node app's `/mcp` route has no authentication. The token is demo-grade, so production does not serve the endpoint | ADR 0001 |
| Real Postgres for the service, in dev, tests and CI | Sharing the embedded database over a socket lost a committed write and crossed statements between connections in two spikes | ADR 0005 |

## Known limitations

- **Months are UTC.** The app has no user time zone. Transactions carry a calendar date; only
  "now" is read in UTC. So west of UTC the page turns to the new month a few hours early: at
  22:00 on 30 November in São Paulo it already shows December. A purchase dated 30 November made
  after that still belongs to November, which is no longer shown and no longer checked, so it
  can put November over budget with no email. East of UTC the page turns late by the same hours.
- **A transaction dated in a future month is not checked when that month arrives.** It counts
  from the first day of its month, but the alert check runs on a change, not on a date. The
  email goes out at the user's next change in that month. This is the cost of having no timer.
- **Currencies are summed together.** Spending is added across accounts whatever their
  currency, as on the dashboard, and shown with the dashboard's currency label. The alert email
  shows amounts without a currency code for this reason.
- **Current month only.** No history and no rollover. Limits are standing, so a past month could
  only be shown against today's limit.
- **Receipt items are not split.** A scanned receipt counts toward the budget of the
  transaction's category, not the categories of its items.
- **A missed notification is not retried by itself.** If the service is down when a transaction
  is saved, the transaction is saved and the alert check is skipped. The email is sent at the
  user's next change that month. This is the cost of having no timer.
- **Saving waits for the alert check, for at most 3 seconds.** Normally the check takes
  milliseconds. If the service hangs, a save takes 3 seconds longer and still succeeds; the
  service finishes the check on its own.
- **An unverified user gets no alert email.** The Budgets page says so. When the address is
  verified, a budget that is already over emails at once.
- **The alert email is English only** and its text lives in the Python service, not in
  Paraglide. The send must happen inside the Python transaction.
- **Tracing is request-id correlation.** One id appears in the Node and the Python log line for
  the same request. OpenTelemetry is the next step; it needs a collector to be worth having.
- **MCP authentication is demo-grade.** A token is minted by a command for one user, reads
  only, and expires within 24 hours, but it cannot be revoked earlier. Real per-user access
  (OAuth or revocable tokens) is a feature of its own; until then the endpoint is not served in
  production.
- **The email is sent while a database connection is held** (ADR 0002), for at most 5 seconds,
  and the service has a pool of 10 connections. A provider that is slow for minutes would use
  them up: the Budgets page would then show "unavailable" and saves would take up to 3 seconds
  longer, until the provider recovers. The fix at scale is an outbox and a worker.
- **Deleting a category in the seconds its alert is being sent can fail.** The service holds an
  uncommitted alert row for that category during the send; the Node app's delete does not see
  it, waits, and then fails on the foreign key. Deleting again works. Found by reading, not
  reproduced; the fix is to lock the category rows first in the delete.
- **Only `NODE_ENV=production` is production**, as in the Node app. Any other value (a staging
  box, for example) is treated as development: the published development secret is accepted and
  the MCP endpoint is served. A deployment that is not production must set its own
  `BUDGETS_SERVICE_SECRET` and keep port 8787 private.
- **The MCP token and the service token are signed with the same secret.** Their audiences keep
  one from being used as the other by mistake, not by someone who holds the secret.
- **Local development needs Postgres.** `pnpm run dev` no longer uses the embedded database in
  `./data/pg`; data there is not migrated.
- **The end-to-end tests use today's date.** A run that crosses midnight UTC on the last day of
  a month could put a transaction in the wrong budget month. The window is a few seconds a month.

## Verified in CI

The workflow ran on GitHub: the full check (with the Postgres service and `uv`) and both image
builds passed. The first run failed before reaching the checks, because `ubuntu-latest` is now
Ubuntu 26.04 and the repository's Playwright cannot install Chromium there; the check job is
pinned to Ubuntu 24.04. Upgrading Playwright is the longer-term fix.

## Verified with an AI assistant

The MCP endpoint was registered with Claude Code (`claude mcp add`, with a token from
`pnpm run mcp:token`) against the running dev service. Asked which budgets were over and for the
status of one budget, it called both tools and answered correctly: Groceries over by 5.00
(105.00 of 100.00), Transport ok with 37.50 left. No email was sent by those reads.

## Verified with Resend

With a real Resend key, the service ran the alert check for a budget that was over. Resend's API
accepted the email (`200 OK`), the service recorded one alert with spent and limit, and a second
check sent nothing. This proves the request the service makes is one Resend accepts. Whether
the message then reached the inbox is outside what the service can see and is not tested.

## Verified by a scripted rehearsal of the demo

On 2026-12-09 a script drove the dev app through the short path of
[demo.md](demo.md): each page state, exactly one alert email, the same request id in the Node and
Python logs, an AI assistant answering through the MCP tools (6 seconds), and the service-down
state. It found three things the tests had not, all in what this work added:

| Found | Fix |
|---|---|
| `pnpm run mcp:token` failed with a Python traceback unless `DATABASE_URL` was set; `pnpm run dev` has a default, this command had none | The command now has the same default, and a missing setting is one line, not a traceback |
| The demo script said to show the service-down state with `pnpm run dev:app`, which uses the embedded database, where the demo user does not exist | `pnpm run dev --without-budgets` starts the Node app alone on the same database |
| With `EMAIL_PROVIDER=resend` and a sender written as `Name address` (no angle brackets), Resend refused every alert with HTTP 422. The app behaved as designed (the transaction saved, the failure was logged, the alert is retried at the next change), but the mistake only showed at the first alert | Both processes now refuse to start with a malformed `EMAIL_FROM` when email is really sent |

`pnpm run demo:reset --email …` was added for the same rehearsal: a clean local database with a
verified user and the demo categories, in one command.

## Verified by two cold reads

On 2026-12-09 two agents that had seen none of this work read the repository: one as a sceptical
senior engineer, one as a non-technical client. Both were asked what they would probe.

- **One defect, fixed:** when the Node app deleted a category between the service's check and its
  insert, the service answered "a budget already exists" (409) for what is "category not found"
  (404). A test failed before the fix.
- **One sentence in these notes was wrong** (which month a late purchase west of UTC belongs to)
  and is corrected above.
- **Five limits were not written down** and now are: the future-dated transaction, the connection
  held during the send, the category deleted mid-send, what counts as production, and the shared
  signing secret.
- **The count of "defects fixed" was loose.** The README now says what the thirteen are.

## After an architecture review

A review of the budgets code for shallow modules and spread-out knowledge led to five changes,
each its own commit with tests:

| Change | What it removed |
|---|---|
| One module lists every budget alert trigger; a guard test fails when a write to transactions or categories does not report to it | Nine call sites held together by a written rule; six of them had no test for the email |
| The HTTP contract is a file generated by the service and checked by both test suites | Error codes, fields and the limit bound copied by hand; a missed code reached the user as "unavailable" |
| The budgets service is the only owner of the budget cap; the Billing page asks it | Two processes reading the same setting, and two pages that could show different numbers |
| The Budgets page's decisions live in a pure module with unit tests | Rules that could only be tested through a browser |
| Creating a budget and changing a limit go through one module in the service | The "commit, check alerts, read" order written in two handlers |

A sixth candidate, one shared statement of the settings both processes validate, was left:
settings change rarely and most mistakes already stop the boot.

## Not verified

- **The container stack with real settings.** Both images build and all three containers become
  healthy; the budgets service answers the app and is not reachable from the host. This was done
  with placeholder secrets, so no user was created and no budget was added in that setup.
- **Stripe.** The plan cap reads the same subscription rows the Stripe webhook writes. Tests and
  the demo write those rows directly.

## Existing defects found and fixed

Each is its own commit with a test, made before the budgets work because budgets depend on them.

| Commit | Defect |
|---|---|
| `253b7d3` | Transaction dates were shown a day early west of UTC. This was the one failing end-to-end test on the untouched copy |
| `c0bf205` | Receipt-scanned transactions were stored as income, so they would never count toward a budget. Existing rows are migrated |
| `409931b` | `deleteCategory` did not check the owner: a signed-in user could delete another user's category by id |
| `a0a9abc` | Receipt item categories and the spending flow chart were not scoped to the user |
| `3a6887a` | A category end-to-end test failed 2 to 5 times in 15 runs (it matched text in a closing dialog) |
| after the first CI runs | A rule-deletion end-to-end test (`tests/e2e/import-rules.spec.ts`) failed once in CI and 3 times in 40 local runs: it counted a deleted row before the list had refreshed |
| with the review follow-ups | The Node app's container could not store receipt images: it runs as a non-root user and could not create `./data` (`EACCES`, confirmed in the image). The `Dockerfile` now creates that directory for the app user, and the stack mounts a volume there |
| after a red CI run | The receipt page ignored the category the user picked and saved the suggested one, unless another field was changed afterwards (a stale save handler). It showed up as a budgets test failing now and then; a new test failed 5 of 5 before the fix |
| after a second red CI run | The receipt scan read the user's categories without an order. The first top-level category is the suggested parent in test mode and the fallback parent with a real AI provider, so the suggestion depended on where Postgres stored the rows; about 1 run in 60 a test got another parent. The query is now ordered. My first fix for that test (wait and retry) was wrong and did not help |
| after a second red CI run | Two unit-test files start an in-memory Postgres and apply every migration, which takes 3 to 5 s on a CI runner against Vitest's 5 s default; one run reached 5.2 s. Those two files now have a 30 s limit |
| with the retrospective | A signed-in user could attach a receipt to another user's transaction: the receipt save checked the transaction's owner only after it had written the receipt row. The owner's transaction was then listed twice. Found by the new owner-filter guard (`tests/tenant-scope.test.ts`); a new end-to-end test failed before the fix |
| with the retrospective | `CLAUDE.md` and `AGENTS.md` referred to an "e2e writing skill" and a `playwright-cli` that are not in the repository. The agent guidance was rewritten ([docs/agent-harness.md](../agent-harness.md)), and a check now fails when it names a path that does not exist |
| before the hand-in | Two receipt end-to-end tests asserted on the "Analyzing receipt..." state, which lasts only as long as the scan request; the fake AI answers at once. Run alone, the first failed 11 times in 30. The tests now hold that request until the state has been seen (100 passes) |

## Existing issues found and not fixed

- **The `/mcp` route has no authentication.** It is a scaffold leftover that only adds to-do
  items to a file. Removing it or putting it behind authentication is a product decision.
- **The CI workflow refers to `docs/runbooks/deploy.md` and `features/104`**, which do not
  exist in this copy.
- **Dialogs log "Missing Description" accessibility warnings** in development on several
  existing pages.
- **The unit-test run prints three things that look like failures and are not**, all from the
  untouched copy: `ReferenceError: module is not defined` at start-up, React warnings about table
  elements outside a table (`tests/unit/table.test.tsx` renders them alone), and "close timed out
  after 10000ms" at the end, which adds ten seconds. On a Node newer than the pinned 22 there is
  also a `DEP0205` deprecation warning. The run's result is the "Tests … passed" line.

## Accepted as they are

Reviewed after the last step and left on purpose. Each is either a feature of its own or
outside the ticket.

| Point | Why it stays |
|---|---|
| A missed notification is not retried by itself; a future-dated transaction is not checked when its month arrives; a slow email provider can use up the connection pool | One fix covers all three: an outbox and a worker, or a timer, which reverses the "no timer" decision (ADR 0002) |
| Deleting a category while its alert is being sent can fail once | A window of at most 5 seconds; the fix needs a test against two real connections |
| Anything but `NODE_ENV=production` is treated as development; one secret signs both kinds of token | The existing app's convention; separate secrets and an explicit switch belong with real MCP authentication |
| UTC months, summed currencies, current month only, receipt items not split | Each needs a product rule the app does not have yet |
| A budget's category cannot be edited, only its limit | Remove and add does the same |
| MCP token cannot be revoked; endpoint absent in production | Real per-user access is a feature of its own |
| The end-to-end tests' midnight window on the last day of a month | A few seconds a month; pinning the clock across two processes costs more than it saves |
| The Node app's unauthenticated `/mcp` route | Removing or protecting it is a product decision |
| Accessibility warnings from existing dialogs; references to files that are not in the repository | Existing, unrelated to budgets |
| CI is pinned to Ubuntu 24.04 instead of upgrading Playwright | An upgrade changes the base of the whole end-to-end suite |
| GitHub warns that the workflow's actions target a deprecated Node version | They still run; new versions could not be tested locally |
| Stripe checkout was not exercised | It needs an account; the plan cap reads the same rows the webhook writes |

About the public repository: it is public so the interviewers can read it; the commits carry
the author's own email address; and every green run on `main` publishes two container images to
the account's GitHub packages. All three were accepted knowingly.

## Lessons from a retrospective

Written after the work, from the commit history, the CI runs and the session records.

- **Run CI from the first commit.** The repository was pushed after 26 commits, and the first CI
  runs then failed on two things unrelated to that day's work: a runner image the repository's
  Playwright cannot install on, and a flaky test from the untouched copy. Pushing the untouched
  copy and running CI on it would have shown both before any feature code existed, the same way
  running `pnpm run check` on the untouched copy showed the date defect.
- **A spike tests the interaction the design depends on, with a written pass condition.** The
  first database spike showed concurrent reads and Python transactions working, and ADR 0003 was
  accepted on it. The design depended on something else: a Node write while a Python transaction
  is open. A second spike, run before the service was written, tested that and failed; ADR 0005
  replaced ADR 0003. The cost was one superseded decision, a reverted dependency and a plan
  revision, not rework of the service. Stating up front "this passes if a Node write made during
  an open Python transaction is visible and durable" would have made the first spike the only one.

## What I would do next

1. Per-user time zone, then budget months in that zone.
2. A currency per budget, or conversion, once the dashboard has a rule for mixed currencies.
3. An outbox for notifications, if "the email arrives at the next change" stops being
   acceptable.
4. OpenTelemetry across the two processes.
5. Real authentication for the MCP endpoint, then serve it in production.
