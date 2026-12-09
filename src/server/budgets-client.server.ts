import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db as defaultDb, schema } from "#/db";
import {
  BUDGET_STATES,
  PLANS,
  SERVICE_ERROR_CODES,
  type BudgetErrorCode,
  type BudgetState,
} from "#/lib/budgets-contract";
import { env } from "#/server/env";
import { getLogger } from "#/server/logger";
import { getRequestContext } from "#/server/request-context";

//
// The only place the Node app talks to the Python budgets service
// (docs/adr/0001). The service is private; the Node app has already
// authenticated the browser session and vouches for the user with a
// short-lived signed token. The request id is forwarded so one user action
// can be followed across both processes' logs.

type Db = typeof defaultDb;

export const TOKEN_ISSUER = "finance-tracker-app";
export const TOKEN_AUDIENCE = "budgets-service";
export const TOKEN_TTL_SECONDS = 60;

/** Budget reads and writes. */
const REQUEST_TIMEOUT_MS = 5_000;
/**
 * How long a write waits for the alert check. The check normally takes
 * milliseconds; this bounds what the user waits when the service hangs.
 * Giving up here does not cancel the check: the service finishes it (and
 * its email, up to 5 s per send) on its own.
 */
const EVALUATE_TIMEOUT_MS = 3_000;

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * Mint the HS256 token the budgets service verifies. The subject is the
 * only way a user is named to the service — never a body or a path.
 */
export function mintServiceToken(
  userId: string,
  secret: string = env.budgets.serviceSecret,
  nowMs: number = Date.now(),
): string {
  const issuedAt = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      sub: userId,
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      iat: issuedAt,
      exp: issuedAt + TOKEN_TTL_SECONDS,
    }),
  );
  const signature = createHmac("sha256", secret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export type { BudgetErrorCode, BudgetState };

export interface Budget {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string | null;
  limitMinor: number;
  spentMinor: number;
  /** limit - spent; negative when over budget. */
  leftMinor: number;
  /** Whole percent of the limit that is spent; can exceed 100. */
  percentUsed: number;
  state: BudgetState;
}

export interface BudgetList {
  /** The budget month the amounts refer to, "YYYY-MM" (UTC). */
  month: string;
  budgets: Budget[];
  usage: {
    plan: (typeof PLANS)[number];
    count: number;
    /** Budgets the plan allows; null = unlimited. */
    max: number | null;
  };
}

const KNOWN_CODES: ReadonlySet<string> = new Set(SERVICE_ERROR_CODES);

export interface BudgetError {
  code: BudgetErrorCode;
  /** English, for logs. The UI shows a localized message chosen by `code`. */
  error: string;
  /** The plan's budget cap, with `budget_limit_reached`. */
  limit?: number;
}

export type BudgetResult<T> = { ok: true; data: T } | ({ ok: false } & BudgetError);

const UNAVAILABLE: { ok: false } & BudgetError = {
  ok: false,
  code: "service_unavailable",
  error: "The budgets service is unavailable",
};

/**
 * Turn a non-2xx response into a BudgetError. Anything the service did not
 * explicitly describe — a 5xx, an unknown code, a body that is not JSON —
 * is reported as `service_unavailable`.
 */
export function mapErrorResponse(
  status: number,
  body: unknown,
): { ok: false } & BudgetError {
  const detail =
    typeof body === "object" && body !== null && "error" in body
      ? (body as { error: unknown }).error
      : null;
  if (status >= 500 || typeof detail !== "object" || detail === null) {
    return UNAVAILABLE;
  }
  const { code, message, limit } = detail as Record<string, unknown>;
  if (typeof code !== "string" || !KNOWN_CODES.has(code)) return UNAVAILABLE;
  return {
    ok: false,
    code: code as BudgetErrorCode,
    error: typeof message === "string" ? message : code,
    ...(typeof limit === "number" ? { limit } : {}),
  };
}

type FetchLike = typeof fetch;

interface CallOptions {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

async function call<T>(
  userId: string,
  { method, path, body, timeoutMs = REQUEST_TIMEOUT_MS, fetchImpl = fetch }: CallOptions,
  parse: (json: unknown) => T,
): Promise<BudgetResult<T>> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${mintServiceToken(userId)}`,
  };
  const requestId = getRequestContext()?.requestId;
  if (requestId) headers["x-request-id"] = requestId;
  if (body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetchImpl(`${env.budgets.serviceUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    getLogger().error({ err, method, path }, "budgets service unreachable");
    return UNAVAILABLE;
  }

  if (response.ok) {
    if (response.status === 204) return { ok: true, data: parse(null) };
    try {
      return { ok: true, data: parse(await response.json()) };
    } catch (err) {
      getLogger().error({ err, method, path }, "budgets service sent an unreadable response");
      return UNAVAILABLE;
    }
  }

  const failure = mapErrorResponse(
    response.status,
    await response.json().catch(() => null),
  );
  if (failure.code === "service_unavailable" || failure.code === "unauthorized") {
    // Not the user's doing: the service failed, or the two processes
    // disagree about the shared secret.
    getLogger().error(
      { method, path, status: response.status },
      "budgets service request failed",
    );
  }
  return failure;
}

// What the service sends, checked at the seam. A response that does not
// match is "unreadable" and becomes `service_unavailable`, never a
// half-filled row on the page. Unknown extra fields are ignored, so the
// service can add one before the Node app uses it.
// tests/budgets-contract.test.ts compares these with the service's
// contract.json.
export const wireBudgetSchema = z.object({
  id: z.string(),
  category_id: z.string(),
  category_name: z.string(),
  category_color: z.string().nullable(),
  limit_minor: z.number().int(),
  spent_minor: z.number().int(),
  left_minor: z.number().int(),
  percent_used: z.number().int(),
  state: z.enum(BUDGET_STATES),
});

export const wireUsageSchema = z.object({
  plan: z.enum(PLANS),
  count: z.number().int(),
  max: z.number().int().nullable(),
});

export const wireBudgetListSchema = z.object({
  month: z.string(),
  budgets: z.array(wireBudgetSchema),
  usage: wireUsageSchema,
});

export const wireAlertEvaluationSchema = z.object({
  over: z.number().int(),
  sent: z.number().int(),
  failed: z.number().int(),
});

function fromWire(b: z.infer<typeof wireBudgetSchema>): Budget {
  return {
    id: b.id,
    categoryId: b.category_id,
    categoryName: b.category_name,
    categoryColor: b.category_color,
    limitMinor: b.limit_minor,
    spentMinor: b.spent_minor,
    leftMinor: b.left_minor,
    percentUsed: b.percent_used,
    state: b.state,
  };
}

export function toBudget(json: unknown): Budget {
  return fromWire(wireBudgetSchema.parse(json));
}

export function toBudgetList(json: unknown): BudgetList {
  const list = wireBudgetListSchema.parse(json);
  return {
    month: list.month,
    budgets: list.budgets.map(fromWire),
    usage: list.usage,
  };
}

export function listBudgets(
  userId: string,
  fetchImpl?: FetchLike,
): Promise<BudgetResult<BudgetList>> {
  return call(userId, { method: "GET", path: "/budgets", fetchImpl }, toBudgetList);
}

/**
 * How many budgets the user has and how many their plan allows (null =
 * unlimited), as the budgets service counts them. The service owns the
 * budget cap; the Billing page shows this and nothing of its own. Null when
 * the service cannot be reached.
 */
export async function getBudgetsUsage(
  userId: string,
  fetchImpl?: FetchLike,
): Promise<{ used: number; max: number | null } | null> {
  const result = await listBudgets(userId, fetchImpl);
  if (!result.ok) return null;
  return { used: result.data.usage.count, max: result.data.usage.max };
}

export function createBudget(
  userId: string,
  input: { categoryId: string; limitMinor: number },
  fetchImpl?: FetchLike,
): Promise<BudgetResult<Budget>> {
  return call(
    userId,
    {
      method: "POST",
      path: "/budgets",
      body: { category_id: input.categoryId, limit_minor: input.limitMinor },
      fetchImpl,
    },
    toBudget,
  );
}

export function updateBudgetLimit(
  userId: string,
  budgetId: string,
  limitMinor: number,
  fetchImpl?: FetchLike,
): Promise<BudgetResult<Budget>> {
  return call(
    userId,
    {
      method: "PATCH",
      path: `/budgets/${encodeURIComponent(budgetId)}`,
      body: { limit_minor: limitMinor },
      fetchImpl,
    },
    toBudget,
  );
}

export function deleteBudget(
  userId: string,
  budgetId: string,
  fetchImpl?: FetchLike,
): Promise<BudgetResult<null>> {
  return call(
    userId,
    { method: "DELETE", path: `/budgets/${encodeURIComponent(budgetId)}`, fetchImpl },
    () => null,
  );
}

/**
 * Tell the budgets service that the user's spending may have changed, so it
 * can send over-budget alerts (docs/adr/0002). This is the transport only:
 * handlers do not call it. They report their change to
 * `checkBudgetAlertsAfter` (alert-triggers.server.ts), which decides.
 *
 * It never throws and never fails the caller's write: every problem is
 * logged and swallowed. Users without a budget cost one indexed lookup and
 * no network call.
 */
export async function notifyBudgetsChanged(
  userId: string,
  db: Db = defaultDb,
  fetchImpl?: FetchLike,
): Promise<void> {
  try {
    const anyBudget = await db
      .select({ id: schema.budgets.id })
      .from(schema.budgets)
      .where(eq(schema.budgets.user_id, userId))
      .limit(1);
    if (anyBudget.length === 0) return;

    const result = await call(
      userId,
      {
        method: "POST",
        path: "/internal/alerts/evaluate",
        timeoutMs: EVALUATE_TIMEOUT_MS,
        fetchImpl,
      },
      (json) => wireAlertEvaluationSchema.parse(json),
    );
    if (!result.ok) {
      getLogger().warn(
        { userId, code: result.code },
        "budget alert check failed; it is retried at the user's next change",
      );
    } else if (result.data.failed > 0) {
      getLogger().warn(
        { userId, failed: result.data.failed },
        "budget alert email failed; it is retried at the user's next change",
      );
    }
  } catch (err) {
    getLogger().error({ err, userId }, "budget alert check failed unexpectedly");
  }
}
