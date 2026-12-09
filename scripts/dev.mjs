//
// `pnpm run dev`: the Node app and the Python budgets service together,
// sharing one Postgres (docs/adr/0005). The app is never started without
// the budgets service.
//
// The database is DATABASE_URL from the environment or .env, defaulting to
// the Postgres in docker-compose.yml (`docker compose up -d db`).
//
// `pnpm run dev --without-budgets` starts the Node app alone on that same
// database, to see how the app behaves while the budgets service is down:
// the Budgets page says it is unavailable and everything else works.

import { spawn, spawnSync } from "node:child_process";
import { config } from "dotenv";
import { COMPOSE_DEV_URL, fail, requirePostgres, requireUv } from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });

const databaseUrl = process.env.DATABASE_URL || COMPOSE_DEV_URL;
const budgetsUrl = process.env.BUDGETS_SERVICE_URL || "http://127.0.0.1:8787";
const budgetsPort = new URL(budgetsUrl).port || "8787";

const withoutBudgets = process.argv.includes("--without-budgets");

if (!withoutBudgets) requireUv();
await requirePostgres(databaseUrl, "DATABASE_URL");

const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  BUDGETS_SERVICE_URL: budgetsUrl,
};

// The budgets service refuses to boot with settings it cannot run on (a
// short secret, a malformed email sender). Under `--reload` that refusal is
// a traceback in the log while this command keeps running, so the same
// check runs here first and stops with the one line that names the fix.
if (!withoutBudgets) {
  const settings = spawnSync(
    "uv",
    [
      "run", "--project", "services/budgets", "--frozen", "python", "-c",
      [
        "import sys",
        "from budgets_service.config import get_settings",
        "try:",
        "    get_settings().validate_for_startup()",
        "except RuntimeError as exc:",
        "    sys.exit(str(exc))",
      ].join("\n"),
    ],
    { env, encoding: "utf8" },
  );
  if (settings.status !== 0) {
    fail(
      `The budgets service cannot start with the current settings (environment, .env.local, .env):\n  ${settings.stderr.trim().split("\n").at(-1)}`,
    );
  }
}

const children = [];
if (withoutBudgets) {
  console.log(
    "Budgets service not started (--without-budgets): the Budgets page shows its unavailable state.",
  );
} else {
  children.push(
    spawn(
      "uv",
      [
        "run", "--project", "services/budgets", "--frozen",
        "uvicorn", "budgets_service.main:app",
        "--host", "127.0.0.1", "--port", budgetsPort,
        "--reload", "--reload-dir", "services/budgets/src",
      ],
      { stdio: "inherit", env },
    ),
  );
}
children.push(
  spawn("pnpm", ["exec", "vite", "dev", "--port", "3000", "--host", "127.0.0.1"], {
    stdio: "inherit",
    env,
  }),
);

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 500);
}

for (const child of children) {
  // If either process dies, stop the other: half an app is not a dev server.
  child.on("exit", (code) => stop(code ?? 1));
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
