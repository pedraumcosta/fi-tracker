import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUDGET_STATES,
  MAX_LIMIT_MINOR,
  PLANS,
  SERVICE_ERROR_CODES,
} from "#/lib/budgets-contract";
import { ENTITLED_STATUSES } from "#/server/billing.server";
import {
  mapErrorResponse,
  toBudgetList,
  wireAlertEvaluationSchema,
  wireBudgetListSchema,
  wireBudgetSchema,
  wireUsageSchema,
} from "#/server/budgets-client.server";

//
// The budgets service states its HTTP contract in services/budgets/
// contract.json, generated from its own code and kept current by its own
// test (tests/test_contract.py). This test holds the Node app to the same
// file, so a new error code, response field or bound cannot be half-known:
// one of the two suites fails first. Same idea as the shared token vector.

const contract = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../services/budgets/contract.json"), "utf8"),
) as {
  error_codes: string[];
  max_limit_minor: number;
  budget_states: string[];
  plans: string[];
  entitled_statuses: string[];
  fields: Record<string, string[]>;
  example_budget_list: unknown;
};

const keys = (schema: { shape: Record<string, unknown> }) => Object.keys(schema.shape).sort();

describe("the contract with the budgets service", () => {
  it("knows exactly the error codes the service can answer with", () => {
    expect([...SERVICE_ERROR_CODES].sort()).toEqual(contract.error_codes);
  });

  it("passes every one of those codes through to the caller", () => {
    for (const code of contract.error_codes) {
      expect(mapErrorResponse(400, { error: { code, message: "x" } }).code).toBe(code);
    }
    // A code outside the contract is not guessed at.
    expect(mapErrorResponse(400, { error: { code: "brand_new", message: "x" } }).code).toBe(
      "service_unavailable",
    );
  });

  it("uses the same bound for a limit", () => {
    expect(MAX_LIMIT_MINOR).toBe(contract.max_limit_minor);
  });

  it("knows the same budget states and plans", () => {
    expect([...BUDGET_STATES]).toEqual(contract.budget_states);
    expect([...PLANS]).toEqual(contract.plans);
  });

  it("counts the same subscription statuses as Pro", () => {
    // Both processes derive the plan from the same rows; if these differ a
    // user could be Pro for scans and Free for budgets.
    expect([...ENTITLED_STATUSES].sort()).toEqual(contract.entitled_statuses);
  });

  it("reads exactly the fields the service sends", () => {
    expect(keys(wireBudgetSchema)).toEqual(contract.fields.budget);
    expect(keys(wireBudgetListSchema)).toEqual(contract.fields.budget_list);
    expect(keys(wireUsageSchema)).toEqual(contract.fields.usage);
    expect(keys(wireAlertEvaluationSchema)).toEqual(contract.fields.alert_evaluation);
  });

  it("parses the service's own example response", () => {
    const list = toBudgetList(contract.example_budget_list);
    expect(list.month).toBe("2026-07");
    expect(list.usage).toEqual({ plan: "free", count: 2, max: 3 });
    expect(list.budgets[0]).toEqual({
      id: "b-1",
      categoryId: "c-1",
      categoryName: "Groceries",
      categoryColor: "#22c55e",
      limitMinor: 10_000,
      spentMinor: 12_550,
      leftMinor: -2_550,
      percentUsed: 125,
      state: "over",
    });
    expect(list.budgets[1].categoryColor).toBeNull();
  });

  it("refuses a response that is missing a field, or has a state it does not know", () => {
    const example = contract.example_budget_list as { budgets: Record<string, unknown>[] };
    const { spent_minor: _dropped, ...withoutSpent } = example.budgets[0];
    expect(() => toBudgetList({ ...example, budgets: [withoutSpent] })).toThrow();
    expect(() =>
      toBudgetList({ ...example, budgets: [{ ...example.budgets[0], state: "paused" }] }),
    ).toThrow();
  });
});
