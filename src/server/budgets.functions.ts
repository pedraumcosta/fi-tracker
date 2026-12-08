import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  createBudget as createBudgetCall,
  deleteBudget as deleteBudgetCall,
  listBudgets,
  updateBudgetLimit,
} from "#/server/budgets-client.server";
import { requireUserId } from "#/server/session";

//
// Budgets are owned by the Python budgets service (docs/adr/0001). These
// server functions only authenticate the session and forward the call; no
// budget rule lives here. Failures come back as `{ error, code }` with a
// stable code the UI localizes, like the account limit in accounts.tsx.

// The column is a 32-bit integer; the service enforces the same bound.
const limitMinor = z.number().int().positive().max(2_000_000_000);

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

export const getBudgets = createServerFn({ method: "GET" }).handler(async () => {
  const userId = await requireUserId();
  const result = await listBudgets(userId);
  if (!result.ok) return { error: result.error, code: result.code };
  return result.data;
});

export const createBudget = createServerFn({ method: "POST" })
  .inputValidator(createBudgetSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    const result = await createBudgetCall(userId, data);
    if (!result.ok) {
      return { error: result.error, code: result.code, limit: result.limit };
    }
    return { budget: result.data };
  });

export const updateBudget = createServerFn({ method: "POST" })
  .inputValidator(updateBudgetSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    const result = await updateBudgetLimit(userId, data.id, data.limitMinor);
    if (!result.ok) return { error: result.error, code: result.code };
    return { budget: result.data };
  });

export const deleteBudget = createServerFn({ method: "POST" })
  .inputValidator(deleteBudgetSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    const result = await deleteBudgetCall(userId, data.id);
    if (!result.ok) return { error: result.error, code: result.code };
    return { success: true };
  });
