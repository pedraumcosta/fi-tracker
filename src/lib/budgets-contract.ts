//
// The Node app's side of the contract with the Python budgets service
// (docs/adr/0001). The service states its side in services/budgets/
// contract.json; tests/budgets-contract.test.ts fails when the two differ.
//
// Client-safe: constants and types only, so the Budgets page can import it.

/** Codes the service answers with. */
export const SERVICE_ERROR_CODES = [
  "unauthorized",
  "budget_not_found",
  "category_not_found",
  "budget_exists",
  "budget_limit_reached",
  "validation_error",
] as const;

/** `service_unavailable` is added by the Node app: the service did not
 * answer, or answered with something it does not understand. */
export type BudgetErrorCode =
  | (typeof SERVICE_ERROR_CODES)[number]
  | "service_unavailable";

export const BUDGET_STATES = ["ok", "near_limit", "over"] as const;
export type BudgetState = (typeof BUDGET_STATES)[number];

export const PLANS = ["free", "pro"] as const;

/** The limit column is a 32-bit integer; the service enforces this bound. */
export const MAX_LIMIT_MINOR = 2_000_000_000;
