import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { test, expect, type Page } from "./fixtures";

//
// Monthly category budgets, end to end: the browser, the Node app, the
// Python budgets service and Postgres. Every test signs in as a fresh user
// seeded with the default categories ("Groceries" with sub-categories such
// as "Alcohol", "Transport", "Health", …) and a "Main" account.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The budgets service's test-only inbox (TEST_MODE), see playwright.config.ts. */
const BUDGETS_SERVICE_URL = "http://127.0.0.1:8787";

// Budgets follow the UTC calendar month. A run that straddles midnight UTC
// on the last day of a month could see these dates fall in different months;
// that window is a few seconds a month and is accepted.
const NOW = new Date();
const TODAY = NOW.toISOString().slice(0, 10);
const LAST_MONTH = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - 1, 15))
  .toISOString()
  .slice(0, 10);
const MONTH_LABEL = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
}).format(NOW);

function budgetRow(page: Page, category: string) {
  return page.locator(`[data-testid="budget-row"][data-category="${category}"]`);
}

async function openBudgets(page: Page) {
  await page.goto("/budgets");
  await expect(page.getByTestId("budgets-usage")).toBeVisible();
}

/** Add a budget through the dialog. `category` is the picker label, e.g.
 * "Groceries" or "Groceries › Alcohol". Must be on the Budgets page. */
async function addBudget(page: Page, category: string, limit: string) {
  await page.getByRole("banner").getByRole("button", { name: "Add budget" }).click();
  const dialog = page.getByRole("dialog", { name: "Add budget" });
  await dialog.getByLabel("Category").selectOption({ label: category });
  await dialog.getByLabel(/Monthly limit/).fill(limit);
  await dialog.getByRole("button", { name: "Add budget" }).click();
  await expect(dialog).toBeHidden();
  await expect(budgetRow(page, category.split(" › ").at(-1)!)).toBeVisible();
}

/** Add a transaction through the Transactions page. An expense unless
 * `income` is set. `category` is the option text: "Groceries", "— Alcohol". */
async function addTransaction(
  page: Page,
  opts: {
    description: string;
    amount: string;
    category: string;
    date?: string;
    income?: boolean;
  },
) {
  await page.goto("/transactions");
  await page
    .getByRole("banner")
    .getByRole("button", { name: "Add Transaction" })
    .click();
  const modal = page.getByRole("dialog", { name: "New Transaction" });
  await modal.getByLabel("Date").fill(`${opts.date ?? TODAY}T00:00`);
  await modal.getByLabel("Description").fill(opts.description);
  await modal
    .getByRole("spinbutton", { name: "Amount", exact: true })
    .fill(opts.amount);
  await modal.getByLabel("Account").selectOption({ label: "Main (PLN)" });
  await modal.getByLabel("Category").selectOption(opts.category);
  if (opts.income) await modal.getByLabel("Income").check();
  await modal.getByRole("button", { name: "Create Transaction" }).click();
  await expect(modal).toBeHidden();
}

async function alertEmails(page: Page, username: string) {
  const to = encodeURIComponent(`${username}@example.com`);
  const res = await page.request.get(`${BUDGETS_SERVICE_URL}/test/emails?to=${to}`);
  expect(res.ok()).toBe(true);
  const { emails } = (await res.json()) as {
    emails: { to: string; subject: string; text: string }[];
  };
  return emails;
}

async function setPlan(page: Page, plan: "free" | "pro") {
  const res = await page.request.post(`/test-set-plan?plan=${plan}`);
  expect(res.ok()).toBe(true);
}

test.describe("Budgets", () => {
  test("is reachable from the sidebar and starts empty", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Budgets" }).click();

    await expect(page).toHaveURL("/budgets");
    await expect(
      page.getByRole("heading", { name: "Budgets", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("banner")).toContainText(MONTH_LABEL);
    await expect(page.getByRole("heading", { name: "No budgets yet" })).toBeVisible();
    await expect(page.getByTestId("budgets-usage")).toHaveText("0 of 3 budgets");
    await expect(page.getByTestId("budget-row")).toHaveCount(0);
  });

  test("adds a budget, changes its limit and removes it", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "500");

    const row = budgetRow(page, "Groceries");
    await expect(row.getByTestId("budget-limit")).toHaveText("500.00 PLN");
    await expect(row.getByTestId("budget-spent")).toHaveText("0.00 PLN");
    await expect(row.getByTestId("budget-left")).toHaveText("500.00 PLN");
    await expect(row.getByTestId("budget-state")).toHaveText("On track");
    await expect(page.getByTestId("budgets-usage")).toHaveText("1 of 3 budgets");

    // The category is no longer offered for a second budget.
    await page.getByRole("banner").getByRole("button", { name: "Add budget" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add budget" });
    await expect(
      addDialog.getByLabel("Category").locator("option", { hasText: /^Groceries$/ }),
    ).toHaveCount(0);
    await addDialog.getByRole("button", { name: "Cancel" }).click();

    // Change the limit; a comma works as the decimal separator.
    await row.getByTestId("edit-budget").click();
    const editDialog = page.getByRole("dialog", { name: "Change budget limit" });
    await expect(editDialog.getByLabel(/Monthly limit/)).toHaveValue("500.00");
    await expect(editDialog.getByLabel("Category")).toBeDisabled();
    await editDialog.getByLabel(/Monthly limit/).fill("750,50");
    await editDialog.getByRole("button", { name: "Save Changes" }).click();
    await expect(editDialog).toBeHidden();
    await expect(row.getByTestId("budget-limit")).toHaveText("750.50 PLN");

    // The change is stored, not just shown.
    await page.reload();
    await expect(row.getByTestId("budget-limit")).toHaveText("750.50 PLN");

    // Remove: cancelling keeps it, confirming removes it.
    await row.getByTestId("delete-budget").click();
    const confirm = page.getByRole("alertdialog", { name: "Remove budget" });
    await expect(confirm).toContainText('Remove the budget for "Groceries"?');
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeVisible();

    await row.getByTestId("delete-budget").click();
    await confirm.getByRole("button", { name: "Remove" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "No budgets yet" })).toBeVisible();
    await expect(page.getByTestId("budgets-usage")).toHaveText("0 of 3 budgets");
  });

  test("rejects a missing category and limits that are not above zero", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await page.getByRole("banner").getByRole("button", { name: "Add budget" }).click();
    const dialog = page.getByRole("dialog", { name: "Add budget" });
    const submit = dialog.getByRole("button", { name: "Add budget" });
    const limit = dialog.getByLabel(/Monthly limit/);

    await limit.fill("100");
    await submit.click();
    await expect(dialog.getByRole("alert")).toHaveText("Choose a category.");

    await dialog.getByLabel("Category").selectOption({ label: "Groceries" });
    for (const bad of ["", "0", "-50", "abc"]) {
      await limit.fill(bad);
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "Enter a limit greater than zero, for example 500.00.",
      );
    }

    await limit.fill("99999999999");
    await submit.click();
    await expect(dialog.getByRole("alert")).toHaveText("That limit is too large.");

    // Nothing was created along the way.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("budget-row")).toHaveCount(0);
  });

  test("spent and left follow spending; income and refunds do not reduce spent", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "200");

    await addTransaction(page, {
      description: "Weekly shop",
      amount: "60.25",
      category: "Groceries",
    });
    await openBudgets(page);
    const row = budgetRow(page, "Groceries");
    await expect(row.getByTestId("budget-spent")).toHaveText("60.25 PLN");
    await expect(row.getByTestId("budget-left")).toHaveText("139.75 PLN");

    // A refund is a positive amount in the same category.
    await addTransaction(page, {
      description: "Refund for returned item",
      amount: "60.25",
      category: "Groceries",
      income: true,
    });
    await openBudgets(page);
    await expect(row.getByTestId("budget-spent")).toHaveText("60.25 PLN");
    await expect(row.getByTestId("budget-left")).toHaveText("139.75 PLN");
  });

  test("a parent budget includes its sub-categories; a sub-category budget counts only itself", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "300");
    await addBudget(page, "Groceries › Alcohol", "50");
    await expect(budgetRow(page, "Groceries")).toContainText("Includes sub-categories");

    await addTransaction(page, { description: "Wine", amount: "40", category: "— Alcohol" });
    await addTransaction(page, { description: "Bread", amount: "25", category: "Groceries" });

    await openBudgets(page);
    await expect(budgetRow(page, "Groceries").getByTestId("budget-spent")).toHaveText(
      "65.00 PLN",
    );
    await expect(budgetRow(page, "Alcohol").getByTestId("budget-spent")).toHaveText(
      "40.00 PLN",
    );
  });

  test("only this month counts: last month's spending is not included", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Transport", "100");

    await addTransaction(page, {
      description: "Last month's fuel",
      amount: "90",
      category: "Transport",
      date: LAST_MONTH,
    });
    await addTransaction(page, {
      description: "This month's ticket",
      amount: "10",
      category: "Transport",
    });

    await openBudgets(page);
    const row = budgetRow(page, "Transport");
    await expect(row.getByTestId("budget-spent")).toHaveText("10.00 PLN");
    await expect(row.getByTestId("budget-state")).toHaveText("On track");
  });

  test("shows near limit, then clearly over budget", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Health", "100");
    const row = budgetRow(page, "Health");
    const bar = row.getByRole("progressbar");
    await expect(row).toHaveAttribute("data-state", "ok");
    await expect(bar).toHaveAttribute("aria-valuenow", "0");

    // 90% of the limit is "near limit".
    await addTransaction(page, { description: "Pharmacy", amount: "90", category: "Health" });
    await openBudgets(page);
    await expect(row.getByTestId("budget-state")).toHaveText("Near limit");
    await expect(row).toHaveAttribute("data-state", "near_limit");
    await expect(bar).toHaveAttribute("aria-valuenow", "90");

    // Exactly at the limit is still not over.
    await addTransaction(page, { description: "Vitamins", amount: "10", category: "Health" });
    await openBudgets(page);
    await expect(row.getByTestId("budget-state")).toHaveText("Near limit");
    await expect(row.getByTestId("budget-left")).toHaveText("0.00 PLN");

    await addTransaction(page, { description: "Dentist", amount: "35.50", category: "Health" });
    await openBudgets(page);
    await expect(row.getByTestId("budget-state")).toHaveText("Over budget by 35.50 PLN");
    await expect(row).toHaveAttribute("data-state", "over");
    await expect(row.getByTestId("budget-spent")).toHaveText("135.50 PLN");
    await expect(row.getByTestId("budget-left")).toHaveText("-35.50 PLN");
    // The bar is full, and the real figure is announced.
    await expect(bar).toHaveAttribute("aria-valuenow", "100");
    await expect(bar).toHaveAttribute("aria-valuetext", "135%");
  });

  test("sends exactly one email when a budget goes over, however much more is spent", async ({
    page,
    signedInUser,
  }) => {
    await openBudgets(page);
    await expect(page.getByTestId("budgets-verify-notice")).toBeHidden();
    await addBudget(page, "Shopping", "100");

    await addTransaction(page, { description: "Shoes", amount: "80", category: "Shopping" });
    expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

    await addTransaction(page, { description: "Jacket", amount: "45", category: "Shopping" });
    const emails = await alertEmails(page, signedInUser.username);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toBe("You are over your Shopping budget");
    expect(emails[0].text).toContain("Limit: 100.00");
    expect(emails[0].text).toContain("Spent: 125.00");
    expect(emails[0].text).toContain("Over by: 25.00");
    expect(emails[0].text).toContain("http://127.0.0.1:3000/budgets");

    // More overspending, and looking at the page, send nothing further.
    await addTransaction(page, { description: "Bag", amount: "60", category: "Shopping" });
    await openBudgets(page);
    await expect(budgetRow(page, "Shopping").getByTestId("budget-state")).toHaveText(
      "Over budget by 85.00 PLN",
    );
    expect(await alertEmails(page, signedInUser.username)).toHaveLength(1);
  });

  test("an unverified user is told no email will come; verifying sends the pending one", async ({
    page,
  }) => {
    const res = await page.request.post("/test-create-user?seed=defaults&verified=false");
    expect(res.ok()).toBe(true);
    const { username, email } = (await res.json()) as { username: string; email: string };

    await openBudgets(page);
    await expect(page.getByTestId("budgets-verify-notice")).toHaveText(
      "You will not get an email when you go over a budget until you verify your email address.",
    );

    await addBudget(page, "Shopping", "100");
    await addTransaction(page, { description: "Coat", amount: "150", category: "Shopping" });
    await openBudgets(page);
    await expect(budgetRow(page, "Shopping")).toHaveAttribute("data-state", "over");
    expect(await alertEmails(page, username)).toHaveLength(0);

    // Verify the address through the real link. The budget is already over,
    // so the email goes out now and not at the next transaction.
    await page.getByRole("button", { name: "Resend verification email" }).click();
    await expect(page.getByText("Verification email sent")).toBeVisible();
    let link: string | undefined;
    await expect
      .poll(async () => {
        const inbox = await page.request.get(`/test-emails?to=${encodeURIComponent(email)}`);
        const { emails } = (await inbox.json()) as { emails: { subject: string; text: string }[] };
        link = emails
          .find((e) => e.subject.includes("Verify"))
          ?.text.match(/https?:\/\/\S+token=[A-Za-z0-9_-]+/)?.[0];
        return link;
      })
      .toBeTruthy();
    await page.goto(link!);
    await expect(page.getByText("Your email has been verified")).toBeVisible();

    const emails = await alertEmails(page, username);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toBe("You are over your Shopping budget");

    await openBudgets(page);
    await expect(page.getByTestId("budgets-verify-notice")).toBeHidden();
  });

  test("lowering a limit below what is spent sends the email", async ({
    page,
    signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Housing", "1000");
    await addTransaction(page, { description: "Rent", amount: "800", category: "Housing" });
    expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

    await openBudgets(page);
    const row = budgetRow(page, "Housing");
    await row.getByTestId("edit-budget").click();
    const dialog = page.getByRole("dialog", { name: "Change budget limit" });
    await dialog.getByLabel(/Monthly limit/).fill("700");
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await expect(dialog).toBeHidden();

    await expect(row.getByTestId("budget-state")).toHaveText("Over budget by 100.00 PLN");
    const emails = await alertEmails(page, signedInUser.username);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toBe("You are over your Housing budget");
  });

  test("free plan allows three budgets; Pro is unlimited; a downgrade keeps existing budgets working", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "100");
    await addBudget(page, "Transport", "100");
    await addBudget(page, "Health", "100");

    // At the cap: the fourth is blocked and the way out is offered.
    const addButton = page.getByRole("banner").getByRole("button", { name: "Add budget" });
    await expect(page.getByTestId("budgets-usage")).toHaveText("3 of 3 budgets");
    await expect(addButton).toBeDisabled();
    const banner = page.getByTestId("budgets-cap-banner");
    await expect(banner).toContainText(
      "The free plan is limited to 3 budgets. Upgrade to Pro for unlimited budgets.",
    );
    await banner.getByRole("link", { name: "Upgrade to Pro" }).click();
    await expect(page).toHaveURL("/billing");
    await expect(page.getByTestId("billing-budgets-usage")).toHaveText("3 of 3 budgets");

    // Pro: no cap.
    await setPlan(page, "pro");
    await openBudgets(page);
    await expect(page.getByTestId("budgets-usage")).toHaveText("3 budgets (unlimited)");
    await expect(page.getByTestId("budgets-cap-banner")).toHaveCount(0);
    await addBudget(page, "Shopping", "100");
    await expect(page.getByTestId("budgets-usage")).toHaveText("4 budgets (unlimited)");

    // Back to free with four budgets: nothing is removed or locked, only
    // adding is blocked.
    await setPlan(page, "free");
    await openBudgets(page);
    await expect(page.getByTestId("budgets-usage")).toHaveText("4 of 3 budgets");
    await expect(page.getByTestId("budget-row")).toHaveCount(4);
    await expect(addButton).toBeDisabled();
    await expect(page.getByTestId("budgets-cap-banner")).toContainText(
      "Your existing budgets keep working",
    );

    const row = budgetRow(page, "Shopping");
    await row.getByTestId("edit-budget").click();
    const dialog = page.getByRole("dialog", { name: "Change budget limit" });
    await dialog.getByLabel(/Monthly limit/).fill("250");
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByTestId("budget-limit")).toHaveText("250.00 PLN");

    // Removing down to below the cap allows adding again.
    for (const category of ["Shopping", "Health"]) {
      await budgetRow(page, category).getByTestId("delete-budget").click();
      await page
        .getByRole("alertdialog", { name: "Remove budget" })
        .getByRole("button", { name: "Remove" })
        .click();
      await expect(budgetRow(page, category)).toHaveCount(0);
    }
    await expect(page.getByTestId("budgets-usage")).toHaveText("2 of 3 budgets");
    await expect(addButton).toBeEnabled();
  });

  test("deleting a category warns about its budget and removes it", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    // The budget is on a sub-category of the category that gets deleted.
    await addBudget(page, "Transport › Fuel", "100");

    await page.goto("/categories");
    const main = page.locator("main");

    // A category without a budget anywhere below it: no warning.
    await main
      .getByTestId("category-row")
      .filter({ hasText: /^Health/ })
      .getByTestId("delete-category")
      .click();
    const confirm = page.getByRole("alertdialog", { name: "Delete Category" });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByTestId("delete-removes-budget")).toHaveCount(0);
    await confirm.getByRole("button", { name: "Cancel" }).click();

    await main
      .getByTestId("category-row")
      .filter({ hasText: /^Transport/ })
      .getByTestId("delete-category")
      .click();
    await expect(confirm.getByTestId("delete-removes-budget")).toHaveText(
      "This category, or one of its sub-categories, has a budget. The budget will be removed too.",
    );
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(
      main.getByTestId("category-row").filter({ hasText: /^Transport/ }),
    ).toHaveCount(0);

    await openBudgets(page);
    await expect(page.getByTestId("budget-row")).toHaveCount(0);
    await expect(page.getByTestId("budgets-usage")).toHaveText("0 of 3 budgets");
  });

  test("deleting a category with reassignment moves its spending to the other budget", async ({
    page,
    signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Transport", "500");
    await addBudget(page, "Health", "100");
    await addTransaction(page, { description: "Taxi", amount: "120", category: "Transport" });

    await page.goto("/categories");
    await page
      .locator("main")
      .getByTestId("category-row")
      .filter({ hasText: /^Transport/ })
      .getByTestId("delete-category")
      .click();
    const confirm = page.getByRole("alertdialog", { name: "Delete Category" });
    await expect(confirm.getByTestId("delete-removes-budget")).toBeVisible();
    await confirm.locator("#reassign-target").selectOption({ label: "Health" });
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(confirm).toBeHidden();

    // The deleted category's budget is gone; its limit was not moved. The
    // spending now counts toward Health, which is over as a result.
    await openBudgets(page);
    await expect(budgetRow(page, "Transport")).toHaveCount(0);
    const health = budgetRow(page, "Health");
    await expect(health.getByTestId("budget-limit")).toHaveText("100.00 PLN");
    await expect(health.getByTestId("budget-spent")).toHaveText("120.00 PLN");
    await expect(health.getByTestId("budget-state")).toHaveText("Over budget by 20.00 PLN");

    const emails = await alertEmails(page, signedInUser.username);
    expect(emails.map((e) => e.subject)).toEqual(["You are over your Health budget"]);
  });

  test("a scanned receipt counts toward the budget of its category and sends the email", async ({
    page,
    signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "30");

    await page.goto("/receipts/scan");
    await page
      .getByTestId("file-input")
      .setInputFiles(path.join(__dirname, "fixtures", "images", "receipt-test.png"));
    await expect(page.getByTestId("loading-spinner")).toBeHidden();
    await expect(page.getByTestId("receipt-total-input")).toHaveValue("36.99");
    await page.getByTestId("parent-category-select").selectOption({ label: "Groceries" });
    await page.getByTestId("account-select").selectOption({ index: 1 });
    await page.getByTestId("save-receipt-btn").click();
    await expect(page.getByText("Receipt saved successfully")).toBeVisible();

    await openBudgets(page);
    const row = budgetRow(page, "Groceries");
    await expect(row.getByTestId("budget-spent")).toHaveText("36.99 PLN");
    await expect(row.getByTestId("budget-state")).toHaveText("Over budget by 6.99 PLN");
    expect(await alertEmails(page, signedInUser.username)).toHaveLength(1);
  });

  // Every way spending can rise must end in the email (docs/adr/0002). The
  // tests above cover adding a transaction, deleting a category with
  // reassignment, a scanned receipt and email verification; these cover the
  // rest. tests/alert-triggers.test.ts guards that each write reports at all.
  test.describe("the email is sent whichever way spending rises", () => {
    test("editing a transaction's amount", async ({ page, signedInUser }) => {
      await openBudgets(page);
      await addBudget(page, "Shopping", "100");
      await addTransaction(page, { description: "Edit Me Up", amount: "80", category: "Shopping" });
      expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

      await page
        .getByRole("table")
        .getByTestId("transaction-row")
        .filter({ hasText: "Edit Me Up" })
        .getByTestId("edit-transaction")
        .click();
      const modal = page.getByRole("dialog", { name: "Edit Transaction" });
      await modal.getByRole("spinbutton", { name: "Amount", exact: true }).fill("150.00");
      await modal.getByRole("button", { name: "Save Changes" }).click();
      await expect(modal).toBeHidden();

      const emails = await alertEmails(page, signedInUser.username);
      expect(emails.map((e) => e.subject)).toEqual(["You are over your Shopping budget"]);
    });

    test("moving a category under a budgeted parent", async ({ page, signedInUser }) => {
      await page.goto("/categories");
      await page.getByRole("button", { name: "Add Category" }).click();
      await page.getByLabel("Name").fill("Zeta Loose");
      await page.getByRole("button", { name: "Create Category" }).click();
      await expect(page.locator("main").getByText("Zeta Loose")).toBeVisible();

      await openBudgets(page);
      await addBudget(page, "Shopping", "100");
      await addTransaction(page, { description: "Loose", amount: "150", category: "Zeta Loose" });
      expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

      await page.goto("/categories");
      await page
        .getByTestId("category-row")
        .filter({ hasText: "Zeta Loose" })
        .getByTestId("edit-category")
        .click();
      await page.getByLabel("Parent Category").selectOption({ label: "Shopping" });
      await page.getByRole("button", { name: "Save Changes" }).click();
      await expect(page.getByRole("heading", { name: "Edit" })).toBeHidden();

      const emails = await alertEmails(page, signedInUser.username);
      expect(emails.map((e) => e.subject)).toEqual(["You are over your Shopping budget"]);
    });

    test("importing a statement", async ({ page, signedInUser }, testInfo) => {
      await openBudgets(page);
      await addBudget(page, "Groceries", "100");

      // A statement dated today: the seeded BIEDRONKA rule files it under Groceries.
      const csv = testInfo.outputPath("statement.csv");
      fs.writeFileSync(
        csv,
        `Date,Amount,Description,Category\n${TODAY},-150.00,BIEDRONKA 1234 WROCLAW,\n`,
      );
      await page.getByRole("link", { name: "Import" }).click();
      await page.getByTestId("file-input").setInputFiles(csv);
      await expect(page.getByRole("combobox", { name: "Date" })).toBeVisible();
      await page.getByTestId("continue-to-account").click();
      await page.getByRole("combobox", { name: "Account" }).selectOption({ label: "Main (PLN)" });
      await page.getByTestId("continue-to-preview").click();
      await page.getByRole("button", { name: "Confirm Import" }).click();
      await expect(page.getByTestId("import-summary")).toBeVisible();

      const emails = await alertEmails(page, signedInUser.username);
      expect(emails.map((e) => e.subject)).toEqual(["You are over your Groceries budget"]);
    });

    test("a new rule that categorizes existing transactions", async ({ page, signedInUser }) => {
      await openBudgets(page);
      await addBudget(page, "Shopping", "100");
      await addTransaction(page, { description: "QZX Outfitters 77", amount: "150", category: "" });
      expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

      await page.goto("/categorization");
      await page.getByTestId("add-rule").click();
      await page.getByTestId("rule-pattern").fill("QZX Outfitters");
      await page.getByRole("combobox", { name: "Category" }).selectOption({ label: "Shopping" });
      await page.getByTestId("rule-save").click();
      await expect(page.getByTestId("rule-form")).toBeHidden();

      const emails = await alertEmails(page, signedInUser.username);
      expect(emails.map((e) => e.subject)).toEqual(["You are over your Shopping budget"]);
    });

    test("re-categorizing uncategorized transactions", async ({ page, signedInUser }) => {
      await openBudgets(page);
      await addBudget(page, "Groceries", "100");
      // Uncategorized, but it matches the seeded BIEDRONKA rule.
      await addTransaction(page, { description: "BIEDRONKA 4321", amount: "150", category: "" });
      expect(await alertEmails(page, signedInUser.username)).toHaveLength(0);

      await page.goto("/categorization");
      await page.getByTestId("re-categorize-btn").click();
      await expect(page.getByTestId("recategorize-modal")).toBeVisible();
      await page.getByTestId("recat-mode-uncategorized").check();
      await page.getByTestId("recategorize-run").click();
      await expect(page.getByTestId("recategorize-result")).toBeVisible();

      const emails = await alertEmails(page, signedInUser.username);
      expect(emails.map((e) => e.subject)).toEqual(["You are over your Groceries budget"]);
    });
  });

  test("the data export contains budgets", async ({ page, signedInUser: _signedInUser }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "420.50");

    const res = await page.request.get("/api/export-data");
    expect(res.status()).toBe(200);
    const files = unzipSync(new Uint8Array(await res.body()));
    const json = JSON.parse(strFromU8(files["export.json"]));

    expect(json.budgets).toHaveLength(1);
    expect(json.budgets[0].limit_minor).toBe(42050);
    const groceries = json.categories.find((c: { name: string }) => c.name === "Groceries");
    expect(json.budgets[0].category_id).toBe(groceries.id);
    expect(strFromU8(files["budgets.csv"])).toContain('"Groceries","420.50","42050"');
  });

  test("one user's budgets are not visible to another", async ({
    page,
    browser,
    signedInUser: _signedInUser,
  }) => {
    await openBudgets(page);
    await addBudget(page, "Groceries", "100");

    const otherContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      const res = await other.request.post(
        "http://127.0.0.1:3000/test-create-user?seed=defaults",
      );
      expect(res.ok()).toBe(true);
      await other.goto("http://127.0.0.1:3000/budgets");
      await expect(other.getByTestId("budgets-usage")).toHaveText("0 of 3 budgets");
      await expect(other.getByTestId("budget-row")).toHaveCount(0);
    } finally {
      await otherContext.close();
    }
  });
});
