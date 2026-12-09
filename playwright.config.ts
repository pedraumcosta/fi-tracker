import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // Specs other than setup get a fresh, isolated user per test, so they run
  // in parallel. The setup project stays serial because it exercises the
  // global "no users yet" redirect.
  workers: process.env.CI ? 4 : undefined,
  // `dot` prints one character per test and the failures at the end. The
  // HTML report and, for a failed test, test-results/<test>/ (a page
  // snapshot in error-context.md and a trace) hold the detail.
  reporter: process.env.CI
    ? [["dot"], ["github"], ["html", { open: "never" }]]
    : [["dot"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:3000",
    // There are no retries (a flaky test should fail), so "on-first-retry"
    // never recorded anything. Open one with: pnpm exec playwright show-trace
    trace: "retain-on-failure",
    // Run the browser west of UTC on every machine (CI included). Calendar
    // dates must display as stored; a UTC browser hides off-by-one-day bugs.
    timezoneId: "America/Sao_Paulo",
  },
  projects: [
    {
      // Setup specs exercise the global "are there any users yet?" redirect
      // logic, so they must run before any other spec creates a user. They
      // run serially (see test.describe.serial in setup.spec.ts) and the
      // chromium project depends on this finishing.
      name: "setup",
      testMatch: /setup\.spec\.ts/,
      workers: 1,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium",
      testIgnore: /setup\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    // The whole app as it is deployed: the production-built nitro server
    // (`vite preview` doesn't run SSR for TanStack Start) plus the Python
    // budgets service, sharing a Postgres database created for this run and
    // dropped afterwards. See scripts/e2e-server.mjs and docs/adr/0005.
    command: "node scripts/e2e-server.mjs",
    url: "http://127.0.0.1:3000",
    env: {
      // The script sets TEST_MODE=1 and TEST_DATABASE_URL for both
      // processes: the test-only endpoints are enabled, email is captured in
      // memory, and DATABASE_URL is never read.
      PORT: "3000",
      BUDGETS_PORT: "8787",
      AI_FAKE: "1",
      AI_API_KEY: "test-key",
    },
    // Let the script stop both processes and drop its database.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 180_000,
    reuseExistingServer: false, // We don't want to reuse existing server to avoid writing to the live database! Agents: ask the user to close the server if it's open.
  },
});
