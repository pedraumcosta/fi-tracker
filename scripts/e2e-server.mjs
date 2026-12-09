//
// The server Playwright starts for the end-to-end run (playwright.config.ts).
//
// It runs the whole app the way it is deployed: the production-built Node
// server and the Python budgets service, sharing one Postgres database
// (docs/adr/0005). Every run gets a database of its own, created here and
// dropped when the run ends — the setup spec depends on "no users yet".
//
//   1. check `uv` and Postgres; drop databases left by interrupted runs
//   2. create a fresh database
//   3. build the app
//   4. start the budgets service, wait until it answers
//   5. start the Node app (it applies the migrations at startup)
//   6. on shutdown: stop both, drop the database
//
// The build and the two servers write to e2e-logs/servers.log, not to the
// test output: a run logs about 3,500 lines, which buried the one failure
// that mattered. If the build fails or a server stops on its own, the end of
// the log is printed.

import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync } from "node:fs";
import {
  COMPOSE_SERVER_URL,
  query,
  requirePostgres,
  requireUv,
  withDatabase,
} from "./lib/prereqs.mjs";

const SERVER_URL = process.env.BUDGETS_TEST_SERVER_URL || COMPOSE_SERVER_URL;
const APP_PORT = process.env.PORT || "3000";
const BUDGETS_PORT = process.env.BUDGETS_PORT || "8787";
const BUDGETS_URL = `http://127.0.0.1:${BUDGETS_PORT}`;
const DB_PREFIX = "e2e_run_";

requireUv();
await requirePostgres(SERVER_URL, "BUDGETS_TEST_SERVER_URL");

// Only one end-to-end run can exist at a time (the ports are fixed), so any
// database with our prefix is a leftover from a run that was killed.
const leftovers = await query(
  SERVER_URL,
  `SELECT datname FROM pg_database WHERE datname LIKE '${DB_PREFIX}%'`,
);
for (const { datname } of leftovers.rows) {
  await query(SERVER_URL, `DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
}

const database = `${DB_PREFIX}${Date.now()}`;
await query(SERVER_URL, `CREATE DATABASE "${database}"`);
const databaseUrl = withDatabase(SERVER_URL, database);

const LOG_PATH = "e2e-logs/servers.log";
mkdirSync("e2e-logs", { recursive: true });
const logFile = openSync(LOG_PATH, "w");

function printLogTail(lines = 40) {
  try {
    const tail = readFileSync(LOG_PATH, "utf8").trimEnd().split("\n").slice(-lines);
    console.error(`--- last ${tail.length} lines of ${LOG_PATH} ---\n${tail.join("\n")}`);
  } catch {
    // nothing was logged
  }
}

const children = [];
let shuttingDown = false;

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) return resolve();
          const force = setTimeout(() => child.kill("SIGKILL"), 3000);
          child.once("exit", () => {
            clearTimeout(force);
            resolve();
          });
        }),
    ),
  );
  try {
    await query(SERVER_URL, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  } catch (err) {
    // The next run removes it (see "leftovers" above).
    console.error(`could not drop ${database}: ${err.message}`);
  }
  process.exit(code);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => void shutdown(0));
}

function start(name, command, args, options) {
  const child = spawn(command, args, {
    stdio: ["ignore", logFile, logFile],
    ...options,
  });
  children.push(child);
  child.on("error", (err) => {
    console.error(`${name} could not start: ${err.message}`);
    void shutdown(1);
  });
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`${name} exited unexpectedly (code ${code})`);
      printLogTail();
      void shutdown(1);
    }
  });
  return child;
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    // Into the log file, like the servers: the build prints about 350 lines.
    const child = spawn(command, args, { stdio: ["ignore", logFile, logFile], env });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed`)),
    );
  });
}

async function waitFor(url, name, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) return;
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${name} did not answer at ${url} within ${timeoutMs / 1000}s`);
}

// TEST_MODE makes both processes read TEST_DATABASE_URL and never
// DATABASE_URL, capture email in memory, and enable the test-only routes.
const shared = {
  ...process.env,
  TEST_MODE: "1",
  TEST_DATABASE_URL: databaseUrl,
  APP_BASE_URL: `http://127.0.0.1:${APP_PORT}`,
};

try {
  await run("pnpm", ["run", "build"], process.env);
  console.log(`server logs: ${LOG_PATH}`);

  start(
    "budgets service",
    "uv",
    [
      "run", "--project", "services/budgets", "--frozen",
      "uvicorn", "budgets_service.main:app",
      "--host", "127.0.0.1", "--port", BUDGETS_PORT, "--log-level", "warning",
    ],
    { env: { ...shared, LOG_LEVEL: "warning" } },
  );
  await waitFor(`${BUDGETS_URL}/health`, "budgets service");

  start("app", "node", [".output/server/index.mjs"], {
    env: {
      ...shared,
      HOST: "127.0.0.1",
      PORT: APP_PORT,
      BUDGETS_SERVICE_URL: BUDGETS_URL,
    },
  });
} catch (err) {
  console.error(err.message);
  printLogTail();
  await shutdown(1);
}
