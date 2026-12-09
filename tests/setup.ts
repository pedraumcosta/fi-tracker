import "@testing-library/jest-dom/vitest";

// Vitest runs under NODE_ENV=test by default, but our DB / test-only routes
// gate on TEST_MODE=1 instead so the production build (which has NODE_ENV
// replaced at compile time) can still flip into test mode at runtime.
process.env.TEST_MODE = "1";

// Unit tests always run against the in-memory PGlite instance — never a real
// Postgres (or a stale sqlite path) picked up from .env files.
delete process.env.DATABASE_URL;
delete process.env.TEST_DATABASE_URL;

// Many tests make the code fail on purpose (a service that is down, a bad
// response). The app logs those as errors, which reads like a failing run.
// Only fatal logs are printed; set LOG_LEVEL to see the rest.
process.env.LOG_LEVEL ??= "fatal";
