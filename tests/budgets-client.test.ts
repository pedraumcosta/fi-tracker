// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db, schema } from "../src/db/index.ts";
import {
  createBudget,
  deleteBudget,
  listBudgets,
  mapErrorResponse,
  mintServiceToken,
  getBudgetsUsage,
  notifyBudgetsChanged,
  updateBudgetLimit,
} from "../src/server/budgets-client.server.ts";
import { env } from "../src/server/env.ts";
import { runWithRequestContext } from "../src/server/request-context.ts";

const SECRET = "test-budgets-service-secret-0123456789abcdef";

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch stand-in that records calls and answers with a fixed response. */
function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { calls, impl };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const WIRE_BUDGET = {
  id: "b-1",
  category_id: "cat-1",
  category_name: "Food",
  category_color: "#22c55e",
  limit_minor: 10000,
  spent_minor: 11550,
  left_minor: -1550,
  percent_used: 115,
  state: "over",
};

const BUDGET = {
  id: "b-1",
  categoryId: "cat-1",
  categoryName: "Food",
  categoryColor: "#22c55e",
  limitMinor: 10000,
  spentMinor: 11550,
  leftMinor: -1550,
  percentUsed: 115,
  state: "over",
};

describe("service token", () => {
  it("carries the user, issuer, audience and a 60-second expiry", () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const [header, payload, signature] = mintServiceToken("user-1", SECRET, now).split(".");

    expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT" });
    expect(decode(payload)).toEqual({
      sub: "user-1",
      iss: "finance-tracker-app",
      aud: "budgets-service",
      iat: now / 1000,
      exp: now / 1000 + 60,
    });
    expect(signature).toBe(
      createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url"),
    );
  });

  it("matches the vector the Python service verifies", () => {
    // The same literal is checked in services/budgets/tests/test_auth.py, so
    // the two implementations cannot drift apart unnoticed.
    expect(mintServiceToken("user-1", SECRET, Date.UTC(2026, 6, 15, 12, 0, 0))).toBe(
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEiLCJpc3MiOiJmaW5hbmNlLXRyYWNrZXItYXBwIiwiYXVkIjoiYnVkZ2V0cy1zZXJ2aWNlIiwiaWF0IjoxNzg0MTE2ODAwLCJleHAiOjE3ODQxMTY4NjB9.rm2lBv4T9tz5hiieq1iYokhTMJbzlTrljmqmeEYkbGc",
    );
  });

  it("is signed with the configured secret by default", () => {
    const [header, payload, signature] = mintServiceToken("user-1").split(".");
    expect(signature).toBe(
      createHmac("sha256", env.budgets.serviceSecret)
        .update(`${header}.${payload}`)
        .digest("base64url"),
    );
  });

  it("differs per user and per secret", () => {
    const now = Date.now();
    const base = mintServiceToken("user-1", SECRET, now);
    expect(mintServiceToken("user-2", SECRET, now)).not.toBe(base);
    expect(mintServiceToken("user-1", `${SECRET}x`, now)).not.toBe(base);
  });
});

describe("error mapping", () => {
  it("passes through the codes the service defines", () => {
    expect(
      mapErrorResponse(403, {
        error: { code: "budget_limit_reached", message: "Limited to 3", limit: 3 },
      }),
    ).toEqual({
      ok: false,
      code: "budget_limit_reached",
      error: "Limited to 3",
      limit: 3,
    });
    expect(
      mapErrorResponse(409, { error: { code: "budget_exists", message: "Exists" } }),
    ).toEqual({ ok: false, code: "budget_exists", error: "Exists" });
    for (const code of [
      "unauthorized",
      "budget_not_found",
      "category_not_found",
      "validation_error",
    ]) {
      expect(mapErrorResponse(400, { error: { code, message: "m" } }).code).toBe(code);
    }
  });

  it("reports anything else as service_unavailable", () => {
    const unavailable = {
      ok: false,
      code: "service_unavailable",
      error: "The budgets service is unavailable",
    };
    // a server error, even with a well-formed body
    expect(
      mapErrorResponse(500, { error: { code: "budget_exists", message: "x" } }),
    ).toEqual(unavailable);
    // a code this app does not know
    expect(mapErrorResponse(400, { error: { code: "new_code" } })).toEqual(unavailable);
    // bodies that are not the service's error shape
    expect(mapErrorResponse(404, null)).toEqual(unavailable);
    expect(mapErrorResponse(404, "Not Found")).toEqual(unavailable);
    expect(mapErrorResponse(404, { detail: "Not Found" })).toEqual(unavailable);
  });
});

describe("requests to the budgets service", () => {
  it("lists budgets with the user's token and the forwarded request id", async () => {
    const { calls, impl } = fakeFetch(() =>
      json(200, {
        month: "2026-07",
        budgets: [WIRE_BUDGET],
        usage: { plan: "free", count: 1, max: 3 },
      }),
    );

    const result = await runWithRequestContext({ requestId: "req-123" }, () =>
      listBudgets("user-1", impl),
    );

    expect(result).toEqual({
      ok: true,
      data: {
        month: "2026-07",
        budgets: [BUDGET],
        usage: { plan: "free", count: 1, max: 3 },
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${env.budgets.serviceUrl}/budgets`);
    expect(calls[0].init.method).toBe("GET");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-request-id"]).toBe("req-123");
    const token = headers.authorization.replace(/^Bearer /, "");
    expect(decode(token.split(".")[1]).sub).toBe("user-1");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends no request id header outside a request", async () => {
    const { calls, impl } = fakeFetch(() =>
      json(200, { month: "2026-07", budgets: [], usage: { plan: "pro", count: 0, max: null } }),
    );
    await listBudgets("user-1", impl);
    expect(calls[0].init.headers).not.toHaveProperty("x-request-id");
  });

  it("creates a budget, translating field names both ways", async () => {
    const { calls, impl } = fakeFetch(() => json(201, WIRE_BUDGET));

    const result = await createBudget(
      "user-1",
      { categoryId: "cat-1", limitMinor: 10000 },
      impl,
    );

    expect(result).toEqual({ ok: true, data: BUDGET });
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      category_id: "cat-1",
      limit_minor: 10000,
    });
    expect((calls[0].init.headers as Record<string, string>)["content-type"]).toBe(
      "application/json",
    );
  });

  it("changes a limit and removes a budget by id, escaping the id", async () => {
    const patch = fakeFetch(() => json(200, WIRE_BUDGET));
    await updateBudgetLimit("user-1", "b/1", 5000, patch.impl);
    expect(patch.calls[0].url).toBe(`${env.budgets.serviceUrl}/budgets/b%2F1`);
    expect(patch.calls[0].init.method).toBe("PATCH");
    expect(JSON.parse(patch.calls[0].init.body as string)).toEqual({ limit_minor: 5000 });

    const remove = fakeFetch(() => new Response(null, { status: 204 }));
    expect(await deleteBudget("user-1", "b-1", remove.impl)).toEqual({
      ok: true,
      data: null,
    });
    expect(remove.calls[0].init.method).toBe("DELETE");
    expect(remove.calls[0].init.body).toBeUndefined();
  });

  it("returns the service's error code", async () => {
    const { impl } = fakeFetch(() =>
      json(403, {
        error: { code: "budget_limit_reached", message: "Limited to 3", limit: 3 },
      }),
    );
    expect(
      await createBudget("user-1", { categoryId: "cat-1", limitMinor: 1 }, impl),
    ).toEqual({
      ok: false,
      code: "budget_limit_reached",
      error: "Limited to 3",
      limit: 3,
    });
  });

  it("reports service_unavailable when the service cannot be reached", async () => {
    const { impl } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await listBudgets("user-1", impl)).toEqual({
      ok: false,
      code: "service_unavailable",
      error: "The budgets service is unavailable",
    });
  });

  it("reports service_unavailable for a success response it cannot read", async () => {
    const { impl } = fakeFetch(() => new Response("<html>proxy</html>", { status: 200 }));
    expect((await listBudgets("user-1", impl)).ok).toBe(false);
  });
});

describe("getBudgetsUsage", () => {
  const list = (usage: unknown) => json(200, { month: "2026-07", budgets: [], usage });

  it("reports what the service counts and allows", async () => {
    const free = fakeFetch(() => list({ plan: "free", count: 2, max: 3 }));
    expect(await getBudgetsUsage("user-1", free.impl)).toEqual({ used: 2, max: 3 });

    const pro = fakeFetch(() => list({ plan: "pro", count: 7, max: null }));
    expect(await getBudgetsUsage("user-1", pro.impl)).toEqual({ used: 7, max: null });
  });

  it("is null when the service cannot be reached, so the page can say so", async () => {
    const down = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await getBudgetsUsage("user-1", down.impl)).toBeNull();
  });
});

describe("notifyBudgetsChanged", () => {
  let n = 0;

  async function seedUser(withBudget: boolean): Promise<string> {
    const u = `notify-${++n}-${Date.now()}`;
    await db.insert(schema.users).values({ id: u, username: u, password_hash: "x" });
    if (withBudget) {
      await db.insert(schema.categories).values({ id: `${u}-cat`, user_id: u, name: "Food" });
      await db.insert(schema.budgets).values({
        id: `${u}-b`,
        user_id: u,
        category_id: `${u}-cat`,
        limit_minor: 10000,
      });
    }
    return u;
  }

  it("makes no call for a user without budgets", async () => {
    const user = await seedUser(false);
    const { calls, impl } = fakeFetch(() => json(200, { over: 0, sent: 0, failed: 0 }));

    await notifyBudgetsChanged(user, db, impl);

    expect(calls).toHaveLength(0);
  });

  it("asks the service to evaluate alerts for a user with a budget", async () => {
    const user = await seedUser(true);
    const { calls, impl } = fakeFetch(() => json(200, { over: 1, sent: 1, failed: 0 }));

    await notifyBudgetsChanged(user, db, impl);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${env.budgets.serviceUrl}/internal/alerts/evaluate`);
    expect(calls[0].init.method).toBe("POST");
    const token = (calls[0].init.headers as Record<string, string>).authorization;
    expect(decode(token.split(".")[1]).sub).toBe(user);
  });

  it("is scoped to the user: another user's budget triggers nothing", async () => {
    await seedUser(true);
    const other = await seedUser(false);
    const { calls, impl } = fakeFetch(() => json(200, { over: 0, sent: 0, failed: 0 }));

    await notifyBudgetsChanged(other, db, impl);

    expect(calls).toHaveLength(0);
  });

  it("never throws: an unreachable service, an error or a failed email are swallowed", async () => {
    const user = await seedUser(true);

    const down = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(notifyBudgetsChanged(user, db, down.impl)).resolves.toBeUndefined();

    const broken = fakeFetch(() => json(500, { error: "boom" }));
    await expect(notifyBudgetsChanged(user, db, broken.impl)).resolves.toBeUndefined();

    const emailFailed = fakeFetch(() => json(200, { over: 1, sent: 0, failed: 1 }));
    await expect(notifyBudgetsChanged(user, db, emailFailed.impl)).resolves.toBeUndefined();

    // even a database failure cannot reach the caller
    const brokenDb = {
      select() {
        throw new Error("database is down");
      },
    } as unknown as typeof db;
    await expect(notifyBudgetsChanged(user, brokenDb, down.impl)).resolves.toBeUndefined();
  });
});
