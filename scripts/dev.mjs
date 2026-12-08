//
// `pnpm run dev`: the Node app and the Python budgets service together,
// sharing one Postgres (docs/adr/0005). The app is never started without
// the budgets service.
//
// The database is DATABASE_URL from the environment or .env, defaulting to
// the Postgres in docker-compose.yml (`docker compose up -d db`).

import { spawn } from "node:child_process";
import { config } from "dotenv";
import { COMPOSE_DEV_URL, requirePostgres, requireUv } from "./lib/prereqs.mjs";

config({ path: [".env.local", ".env"], quiet: true });

const databaseUrl = process.env.DATABASE_URL || COMPOSE_DEV_URL;
const budgetsUrl = process.env.BUDGETS_SERVICE_URL || "http://127.0.0.1:8787";
const budgetsPort = new URL(budgetsUrl).port || "8787";

requireUv();
await requirePostgres(databaseUrl, "DATABASE_URL");

const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  BUDGETS_SERVICE_URL: budgetsUrl,
};

const children = [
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
  spawn("pnpm", ["exec", "vite", "dev", "--port", "3000", "--host", "127.0.0.1"], {
    stdio: "inherit",
    env,
  }),
];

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
