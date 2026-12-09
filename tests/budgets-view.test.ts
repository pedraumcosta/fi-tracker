import { describe, expect, it } from "vitest";
import { MAX_LIMIT_MINOR } from "#/lib/budgets-contract";
import {
  addState,
  categoryOptions,
  categoryPath,
  checkForm,
  deleteOutcome,
  monthLabel,
  parentCategoryIds,
  rowView,
} from "#/lib/budgets-view";

describe("a budget row", () => {
  it("reads as ok, near limit or over, with the bar never more than full", () => {
    expect(rowView({ state: "ok", percentUsed: 40, leftMinor: 6_000 })).toEqual({
      tone: "ok",
      barPercent: 40,
      overByMinor: 0,
    });
    expect(rowView({ state: "near_limit", percentUsed: 100, leftMinor: 0 })).toEqual({
      tone: "near_limit",
      barPercent: 100,
      overByMinor: 0,
    });
    expect(rowView({ state: "over", percentUsed: 325, leftMinor: -22_500 })).toEqual({
      tone: "over",
      barPercent: 100,
      overByMinor: 22_500,
    });
  });

  it("shows no overshoot unless the budget is over", () => {
    // Spent exactly at the limit is near limit, not over (docs/adr/0004).
    expect(rowView({ state: "near_limit", percentUsed: 100, leftMinor: 0 }).overByMinor).toBe(0);
  });

  it("names the budget month in words, in UTC", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(monthLabel("2027-01")).toBe("January 2027");
  });
});

describe("categories that can get a budget", () => {
  const food = { id: "food", name: "Food", parent_id: null };
  const groceries = { id: "groc", name: "Groceries", parent_id: "food" };
  const alcohol = { id: "alc", name: "Alcohol", parent_id: "groc" };
  const transport = { id: "tr", name: "Transport", parent_id: null };
  const all = [transport, alcohol, food, groceries];

  it("labels a subcategory with its whole path", () => {
    const byId = new Map(all.map((c) => [c.id, c]));
    expect(categoryPath(food, byId)).toBe("Food");
    expect(categoryPath(alcohol, byId)).toBe("Food › Groceries › Alcohol");
  });

  it("survives a parent cycle and a missing parent", () => {
    const a = { id: "a", name: "A", parent_id: "b" };
    const b = { id: "b", name: "B", parent_id: "a" };
    expect(categoryPath(a, new Map([a, b].map((c) => [c.id, c])))).toBe("B › A");
    const orphan = { id: "o", name: "Orphan", parent_id: "gone" };
    expect(categoryPath(orphan, new Map([[orphan.id, orphan]]))).toBe("Orphan");
  });

  it("offers every category without a budget, sorted by path", () => {
    expect(categoryOptions(all, [{ categoryId: "groc" }])).toEqual([
      { id: "food", label: "Food" },
      { id: "alc", label: "Food › Groceries › Alcohol" },
      { id: "tr", label: "Transport" },
    ]);
    expect(categoryOptions(all, all.map((c) => ({ categoryId: c.id })))).toEqual([]);
  });

  it("knows which categories have subcategories", () => {
    expect([...parentCategoryIds(all)].sort()).toEqual(["food", "groc"]);
  });
});

describe("when a budget can be added", () => {
  it("is allowed below the cap, while a category is still free", () => {
    expect(addState({ count: 2, max: 3 }, 5)).toEqual({
      atCap: false,
      overCap: false,
      canAdd: true,
    });
  });

  it("is blocked at the cap", () => {
    expect(addState({ count: 3, max: 3 }, 5)).toEqual({
      atCap: true,
      overCap: false,
      canAdd: false,
    });
  });

  it("is blocked above the cap after a downgrade, and says so", () => {
    expect(addState({ count: 4, max: 3 }, 5)).toEqual({
      atCap: true,
      overCap: true,
      canAdd: false,
    });
  });

  it("is never capped on an unlimited plan", () => {
    expect(addState({ count: 40, max: null }, 1).canAdd).toBe(true);
  });

  it("is blocked when every category has a budget, without being at the cap", () => {
    expect(addState({ count: 1, max: 3 }, 0)).toEqual({
      atCap: false,
      overCap: false,
      canAdd: false,
    });
  });

  it("is blocked until the list has loaded, or while it is unavailable", () => {
    expect(addState(null, 5).canAdd).toBe(false);
  });
});

describe("the add / change form", () => {
  const adding = { editing: false, categoryId: "c-1" };

  it("accepts a limit in major units and answers in minor units", () => {
    expect(checkForm({ ...adding, limit: "420.50" })).toEqual({ ok: true, limitMinor: 42_050 });
  });

  it("needs a category when adding, not when changing a limit", () => {
    expect(checkForm({ editing: false, categoryId: "", limit: "10" })).toEqual({
      ok: false,
      problem: "category_required",
    });
    expect(checkForm({ editing: true, categoryId: "", limit: "10" })).toEqual({
      ok: true,
      limitMinor: 1_000,
    });
  });

  it.each(["", "abc", "0", "-5", "0.00"])("refuses %j as a limit", (limit) => {
    expect(checkForm({ ...adding, limit })).toEqual({ ok: false, problem: "limit_invalid" });
  });

  it("refuses a limit above what the service stores, and accepts the bound itself", () => {
    const bound = (MAX_LIMIT_MINOR / 100).toFixed(2);
    expect(checkForm({ ...adding, limit: bound })).toEqual({
      ok: true,
      limitMinor: MAX_LIMIT_MINOR,
    });
    expect(checkForm({ ...adding, limit: "20000000.01" })).toEqual({
      ok: false,
      problem: "limit_too_large",
    });
  });
});

describe("after asking to remove a budget", () => {
  it("closes when it was removed", () => {
    expect(deleteOutcome({ ok: true, data: null })).toEqual({ done: true, refresh: false });
  });

  it("treats a budget that is already gone as removed, and refreshes the list", () => {
    expect(deleteOutcome({ ok: false, code: "budget_not_found" })).toEqual({
      done: true,
      refresh: true,
    });
  });

  it("keeps the dialog open with the reason for any other failure", () => {
    expect(deleteOutcome({ ok: false, code: "service_unavailable" })).toEqual({
      done: false,
      code: "service_unavailable",
    });
  });
});
