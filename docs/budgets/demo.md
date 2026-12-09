# Demo script: monthly category budgets

A walk through every acceptance criterion in `TASK.md`, on a local machine. About ten minutes.

Steps 2, 3, 6 to 8 and 10 to 12, the email in the terminal and the request id were run against
the dev server before this file was written. Every row also has an end-to-end test in
`tests/e2e/budgets.spec.ts`.

## Before the interview

```bash
pnpm install
docker compose up -d db      # Postgres 16 on 127.0.0.1:54329
pnpm run dev                 # Node app on :3000, budgets service on :8787
```

Keep the terminal that runs `pnpm run dev` visible. Both processes log there, and development
email is printed there instead of being sent.

A new user has no categories and no accounts, so prepare these once:

1. Open `http://127.0.0.1:3000` and create the account.
2. **Verify the email**: copy the `verify-email` link from the terminal and open it. Budget alert
   emails go only to verified addresses. (Before you do, the Budgets page shows a notice saying
   that no email will come; worth showing.)
3. Run `pnpm run demo:seed --email YOUR_EMAIL`. It adds the account `Main` and the categories
   `Groceries`, `Groceries › Alcohol`, `Transport`, `Health` and `Fun`. Or add them by hand in
   Accounts and Categories.

To start again from nothing: stop the dev server, run
`docker compose exec db psql -U postgres -c 'DROP DATABASE finance' -c 'CREATE DATABASE finance'`,
and start it again. The app applies the migrations at startup.

## The demo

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

Step 12, without Stripe (it writes the row a verified Stripe webhook would write):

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

Stop the dev server and run `pnpm run dev:app` (the Node app alone). The Budgets page shows
"Budgets are temporarily unavailable" with a "Try again" button; every other page works, and saving a
transaction still succeeds.

## Checks

```bash
pnpm run check
```

Typecheck, lint and 239 unit tests for the Node app; ruff, strict mypy and 169 tests for the
Python service; 167 end-to-end tests, 16 of them for budgets, run against the built app and the
budgets service on a database created for the run.

## The same thing in containers

```bash
docker compose -f docker-compose.yml -f docker-compose.stack.yml up --build
```

Production mode: both processes refuse to boot without real secrets and a Resend key (the
variables are listed at the top of `docker-compose.stack.yml`). Only the Node app has a host
port; the budgets service is reachable from the app alone.
