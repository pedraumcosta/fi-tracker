//
// What the Budgets page decides, without React: how a budget row reads for
// each state, what the form accepts, which categories can still get a
// budget, and when adding is allowed. The page (routes/_authed/budgets.tsx)
// renders these answers and holds no rules of its own, so the rules are
// tested here in milliseconds (tests/budgets-view.test.ts) and the browser
// tests are left to cover the flows.
//
// Pure and client-safe. It returns data and message *keys*, never text: the
// page turns keys into Paraglide messages.

import { MAX_LIMIT_MINOR, type BudgetErrorCode, type BudgetState } from "#/lib/budgets-contract";
import { parseAmountToMinor } from "#/lib/money";

// --- A budget row ---

export interface RowView {
  /** Drives colour and the state badge. */
  tone: BudgetState;
  /** Width of the progress bar, 0..100: a bar cannot be more than full. */
  barPercent: number;
  /** How far over the limit, in minor units; 0 unless over budget. */
  overByMinor: number;
}

export function rowView(budget: {
  state: BudgetState;
  percentUsed: number;
  leftMinor: number;
}): RowView {
  return {
    tone: budget.state,
    barPercent: Math.min(Math.max(budget.percentUsed, 0), 100),
    overByMinor: budget.state === "over" ? -budget.leftMinor : 0,
  };
}

/** "2026-12" → "December 2026". The budget month is a UTC calendar month. */
export function monthLabel(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

// --- Categories ---

export interface CategoryLike {
  id: string;
  name: string;
  parent_id: string | null;
}

/** "Food › Groceries" for a subcategory, so equal names stay
 * distinguishable. Safe against a parent cycle. */
export function categoryPath(
  category: CategoryLike,
  byId: ReadonlyMap<string, CategoryLike>,
): string {
  const names = [category.name];
  const seen = new Set([category.id]);
  let parentId = category.parent_id;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    seen.add(parentId);
    names.unshift(parent.name);
    parentId = parent.parent_id;
  }
  return names.join(" › ");
}

/** The categories that can still get a budget (one budget per category),
 * labelled with their path and sorted by it. */
export function categoryOptions(
  categories: readonly CategoryLike[],
  budgets: readonly { categoryId: string }[],
): { id: string; label: string }[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const budgeted = new Set(budgets.map((b) => b.categoryId));
  return categories
    .filter((c) => !budgeted.has(c.id))
    .map((c) => ({ id: c.id, label: categoryPath(c, byId) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Ids of categories that have subcategories: a budget on one of them
 * includes its subcategories' spending. */
export function parentCategoryIds(categories: readonly CategoryLike[]): Set<string> {
  return new Set(categories.map((c) => c.parent_id).filter((id): id is string => Boolean(id)));
}

// --- The budget cap ---

export interface Usage {
  count: number;
  /** null = unlimited. */
  max: number | null;
}

export interface AddState {
  /** At or above the plan's budget cap: adding is blocked. */
  atCap: boolean;
  /** Above the cap (after a downgrade): existing budgets keep working. */
  overCap: boolean;
  /** Whether "Add budget" is enabled. */
  canAdd: boolean;
}

/** `usage` is null until the list has loaded, or when it is unavailable. */
export function addState(usage: Usage | null, optionCount: number): AddState {
  const atCap = usage !== null && usage.max !== null && usage.count >= usage.max;
  const overCap = usage !== null && usage.max !== null && usage.count > usage.max;
  return { atCap, overCap, canAdd: usage !== null && !atCap && optionCount > 0 };
}

// --- The form ---

export type FormProblem = "category_required" | "limit_invalid" | "limit_too_large";

export type FormCheck =
  | { ok: true; limitMinor: number }
  | { ok: false; problem: FormProblem };

/** Check the add/change form. A category is required only when adding: a
 * budget's category cannot be changed. */
export function checkForm(input: {
  editing: boolean;
  categoryId: string;
  limit: string;
}): FormCheck {
  if (!input.editing && !input.categoryId) return { ok: false, problem: "category_required" };
  const limitMinor = parseAmountToMinor(input.limit);
  if (limitMinor === null || limitMinor <= 0) return { ok: false, problem: "limit_invalid" };
  if (limitMinor > MAX_LIMIT_MINOR) return { ok: false, problem: "limit_too_large" };
  return { ok: true, limitMinor };
}

// --- Results of the server functions ---

/** The one shape every budgets server function answers with. */
export type BudgetFnResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: BudgetErrorCode; limit?: number };

/** What the page does after asking to remove a budget. A budget that is
 * already gone is what the user asked for: close, and refresh the list. */
export function deleteOutcome(
  result: BudgetFnResult<unknown>,
): { done: true; refresh: boolean } | { done: false; code: BudgetErrorCode } {
  if (result.ok) return { done: true, refresh: false };
  if (result.code === "budget_not_found") return { done: true, refresh: true };
  return { done: false, code: result.code };
}
