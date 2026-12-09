# Demo script: monthly category budgets

A walk through every acceptance criterion in `TASK.md`, on a local machine. The full walk takes
about ten minutes; [the short path](#the-short-path-about-five-minutes) takes about five.

The short path was run against the dev server by a script, step by step, on 2026-12-09: the page
states, the one email, the request id in both logs, the assistant's answer through the MCP tools,
and the service-down state. Every row of the full walk also has an end-to-end test in
`tests/e2e/budgets.spec.ts`.

## Before the interview

```bash
pnpm install
docker compose up -d db                              # Postgres 16 on 127.0.0.1:54329
pnpm run demo:reset --email YOUR_EMAIL               # a clean database and a ready user
pnpm run dev 2>&1 | tee /tmp/fi-tracker-dev.log      # Node app on :3000, budgets service on :8787
```

`demo:reset` recreates the local development database, applies the migrations and creates one
user: your email address, already verified (budget alert emails go only to verified addresses),
with the account `Main` and the categories `Groceries`, `Groceries › Alcohol`, `Transport`,
`Health` and `Fun`. It prints the password. It only touches the Postgres from
`docker-compose.yml`, and only while the dev server is stopped. Run it again to start over.

Sign in at `http://127.0.0.1:3000` before the demo.

**The email.** In development an email is printed in the terminal instead of being sent. Both
processes log there too, so keep a second terminal that shows only the email:

```bash
tail -f /tmp/fi-tracker-dev.log | grep --line-buffered -A7 '^\[email\] To'
```

If your `.env.local` sets `EMAIL_PROVIDER=resend`, email is really sent and nothing is printed.
Start with `EMAIL_PROVIDER=console pnpm run dev …` to print it, or see
[A real email](#a-real-email).

**By hand, to show the unverified notice.** Skip `demo:reset`, create the account in the browser,
and open the Budgets page: it says that no alert email will come until the address is verified.
Then open the `verify-email` link from the terminal and run `pnpm run demo:seed --email YOUR_EMAIL`
for the account and categories.

## The short path (about five minutes)

| # | Do | Show | Criterion |
|---|---|---|---|
| 1 | Budgets → Add budget: `Groceries`, limit `100` | The row; counter "1 of 3 budgets" | The page; add; limit, spent, left |
| 2 | Transactions → add an expense: `Wine`, `95`, category `— Alcohol` | Budgets: spent 95.00, "Near limit" | Parent includes sub-categories |
| 3 | Add an expense `Bread`, `10`, `Groceries` | Row turns red: "Over budget by 5.00"; one email in the second terminal | Clearly over budget; the email |
| 4 | Add an expense `Milk`, `5`, `Groceries` | "Over budget by 10.00"; no second email | At most one per budget per month |
| 5 | Add budgets for `Transport` and `Health`; then run the Pro command below and reload | "3 of 3 budgets" and the upgrade banner; then "3 budgets (unlimited)" | Free plan: 3; Pro: unlimited |
| 6 | In the dev log, find the last Python line with `"path": "/budgets"` | Its `request_id` is the `requestId` of a Node line | One action traced across both processes |
| 7 | Ask an AI assistant through [the MCP tools](#the-mcp-tools) | "Groceries is over by 10.00" | Read-only tools for an assistant |
| 8 | Stop the dev server; `pnpm run dev --without-budgets`; open Budgets, then add a transaction | "Budgets are temporarily unavailable"; the transaction saves | The rest of the app does not depend on the service |

## The full walk

| # | Do | Show | Criterion |
|---|---|---|---|
| 1 | Open the sidebar | "Budgets" below "Transactions" | Page in navigation |
| 2 | Budgets → Add budget: `Groceries`, limit `100` | Row with limit 100.00, spent 0.00, left 100.00; counter "1 of 3 budgets" | Add; limit, spent, left |
| 3 | Transactions → add an expense: `Wine`, `95`, category `— Alcohol` | Budgets: Groceries shows spent 95.00, left 5.00, "Near limit" | Parent includes sub-categories |
| 4 | Add income `20` in `Groceries` (tick Income) | Spent is still 95.00 | Only spending counts |
| 5 | Add an expense dated last month, `500`, `Groceries` | Spent is still 95.00 | Resets every month |
| 6 | Add an expense `Bread`, `10`, `Groceries` | Row turns red: "Over budget by 5.00", left −5.00 | Clearly over budget |
| 7 | Look at the terminal | One email: "You are over your Groceries budget", with month, limit, spent | Email when over budget |
| 8 | Add another expense `Milk`, `5`, `Groceries` | Over by 10.00; **no** second email in the terminal | At most one per budget per month |
| 9 | Edit the Groceries budget: limit `200` | Back to normal, left 90.00 | Change the limit |
| 10 | Add budgets for `Transport` and `Health` | Counter "3 of 3 budgets" | Free plan: 3 |
| 11 | Add budget again | Upgrade banner with a link to Billing; no fourth budget | Free plan blocked at 3 |
| 12 | Run the Pro command below, reload | "3 budgets (unlimited)"; add `Fun` | Pro: unlimited |
| 13 | Delete the `Fun` budget | Row gone | Remove |
| 14 | Categories → delete `Health` | The dialog warns that its budget is removed too | Budgets follow their category |
| 15 | Settings → export data | The zip contains `budgets.csv` | Same compliance as other data |

The Pro command (step 5 of the short path, step 12 of the full walk). Without Stripe, it writes
the row a verified Stripe webhook would write:

```bash
docker compose exec db psql -U postgres -d finance -c \
  "INSERT INTO subscriptions (user_id, plan, status)
   SELECT id, 'pro', 'active' FROM users WHERE email = 'YOUR_EMAIL'
   ON CONFLICT (user_id) DO UPDATE SET plan = 'pro', status = 'active';"
```

Set `plan = 'free'` the same way to show the downgrade: all four budgets stay visible and
editable, and only adding another is blocked.

## Things worth showing in the terminal

- **One request, two processes.** Open the Budgets page and find the Python line
  `"path": "/budgets"`. Its `request_id` is the `requestId` of the Node line for the same server
  function call.
- **The alert.** After step 7 the Python log has `"event": "budget alert sent"` with the user,
  category and month, followed by the `POST /internal/alerts/evaluate` request the Node app made
  after saving the transaction.
- **The service is private.** `curl -i http://127.0.0.1:8787/budgets` returns 401: only the Node
  app holds the secret that signs the 60-second tokens.

## The MCP tools

Two read-only tools on the budgets service, for an AI assistant: `list_budgets` and
`get_budget_status`. With the dev server running:

```bash
TOKEN=$(pnpm -s run mcp:token --email YOUR_EMAIL)     # read-only, one user, 8 hours
claude mcp add --transport http budgets http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer $TOKEN"
```

Then ask the assistant "which of my budgets are over this month?". Amounts are in minor units
(10500 means 105.00). To show the boundary:

- without the header the endpoint answers 401;
- the token is refused by the HTTP API (`curl -H "Authorization: Bearer $TOKEN"
  http://127.0.0.1:8787/budgets` returns 401), and the Node app's tokens are refused by `/mcp`;
- the endpoint does not exist in production mode.

Both lines were run against the dev service, and Claude Code answered the question correctly
through the two tools. Remove the registration afterwards with `claude mcp remove budgets`; the
token expires on its own.

## If the service is down

Stop the dev server and run `pnpm run dev --without-budgets`: the Node app alone, on the same
database. The Budgets page shows "Budgets are temporarily unavailable" with a "Try again" button;
every other page works, and saving a transaction still succeeds.

(`pnpm run dev:app` also starts the Node app alone, but on its embedded database, where the demo
user does not exist.)

## A real email

To send the alert through Resend, set these in `.env.local`, then reset with an address Resend
will deliver to (with Resend's test sender, that is the address of the Resend account):

```bash
EMAIL_PROVIDER=resend
RESEND_API_KEY=…
EMAIL_FROM="Finance Tracker <onboarding@resend.dev>"
```

Both processes refuse to start if `EMAIL_FROM` is not an address or `Name <address>`.

## Checks

```bash
pnpm run check
```

Typecheck, lint and 330 unit tests for the Node app; ruff, strict mypy and 187 tests for the
Python service; 174 end-to-end tests, 21 of them for budgets, run against the built app and the
budgets service on a database created for the run.

## The same thing in containers

```bash
docker compose -f docker-compose.yml -f docker-compose.stack.yml up --build
```

Production mode: both processes refuse to boot without real secrets and a Resend key (the
variables are listed at the top of `docker-compose.stack.yml`). Only the Node app has a host
port; the budgets service is reachable from the app alone.
