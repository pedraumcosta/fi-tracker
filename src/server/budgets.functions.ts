import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_LIMIT_MINOR, type BudgetErrorCode } from "#/lib/budgets-contract";
import type { BudgetFnResult } from "#/lib/budgets-view";
import {
  createBudget as createBudgetCall,
  deleteBudget as deleteBudgetCall,
  listBudgets,
  updateBudgetLimit,
  type Budget,
  type BudgetError,
  type BudgetList,
} from "#/server/budgets-client.server";
import { requireUserId } from "#/server/session";

//
// Budgets are owned by the Python budgets service (docs/adr/0001). These
// server functions only authenticate the session and forward the call; no
// budget rule lives here. Failures carry a stable code the UI localizes.

const limitMinor = z.number().int().positive().max(MAX_LIMIT_MINOR);

const createBudgetSchema = z.object({
  categoryId: z.string().min(1).max(128),
  limitMinor,
});

const updateBudgetSchema = z.object({
  id: z.string().min(1).max(128),
  limitMinor,
});

const deleteBudgetSchema = z.object({
  id: z.string().min(1).max(128),
});

type Failure = { ok: false; code: BudgetErrorCode; limit?: number };

/** Every function here answers `{ ok: true, data }` or this. The English
 * error text stays in the server log; the page localizes by `code`. */
function failure(result: BudgetError): Failure {
  return {
    ok: false,
    code: result.code,
    ...(result.limit === undefined ? {} : { limit: result.limit }),
  };
}

export const getBudgets = createServerFn({ method: "GET" }).handler(
  async (): Promise<BudgetFnResult<BudgetList>> => {
    const userId = await requireUserId();
    const result = await listBudgets(userId);
    return result.ok ? { ok: true, data: result.data } : failure(result);
  },
);

export const createBudget = createServerFn({ method: "POST" })
  .inputValidator(createBudgetSchema)
  .handler(async ({ data }): Promise<BudgetFnResult<Budget>> => {
    const userId = await requireUserId();
    const result = await createBudgetCall(userId, data);
    return result.ok ? { ok: true, data: result.data } : failure(result);
  });

export const updateBudget = createServerFn({ method: "POST" })
  .inputValidator(updateBudgetSchema)
  .handler(async ({ data }): Promise<BudgetFnResult<Budget>> => {
    const userId = await requireUserId();
    const result = await updateBudgetLimit(userId, data.id, data.limitMinor);
    return result.ok ? { ok: true, data: result.data } : failure(result);
  });

export const deleteBudget = createServerFn({ method: "POST" })
  .inputValidator(deleteBudgetSchema)
  .handler(async ({ data }): Promise<BudgetFnResult<null>> => {
    const userId = await requireUserId();
    const result = await deleteBudgetCall(userId, data.id);
    return result.ok ? { ok: true, data: null } : failure(result);
  });
