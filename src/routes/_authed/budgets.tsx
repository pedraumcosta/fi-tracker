import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { m } from "#/paraglide/messages";
import { cn } from "#/lib/utils";
import { formatMoney, parseAmountToMinor } from "#/lib/money";
import { EditButton, DeleteButton } from "#/components/ui/action-buttons";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { CategoryBadge } from "#/components/ui/category-badge";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Select, SelectItem } from "#/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import {
  getBudgets,
  createBudget,
  updateBudget,
  deleteBudget,
} from "#/server/budgets.functions";
import { MAX_LIMIT_MINOR, type BudgetErrorCode } from "#/lib/budgets-contract";
import { getCategories } from "#/server/categories.functions";

export const Route = createFileRoute("/_authed/budgets")({
  component: BudgetsPage,
});

type BudgetsResponse = Awaited<ReturnType<typeof getBudgets>>;
type BudgetList = Exclude<BudgetsResponse, { error: string }>;
type Budget = BudgetList["budgets"][number];
type CategoryRow =
  ReturnType<typeof getCategories> extends Promise<(infer T)[]> ? T : never;


const BUDGETS_QUERY_KEY = ["budgets"] as const;
const CATEGORIES_QUERY_KEY = ["categories"] as const;

/** One fixed currency label, the same one the dashboard uses: amounts are
 * summed across accounts regardless of their currency (docs/adr/0004). */
function money(minor: number): string {
  return formatMoney(minor, m.analytics_currency());
}

/** "2026-12" → "December 2026". The budget month is a UTC calendar month. */
function monthLabel(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

/** A localized message for every error code. The type makes this complete:
 * a new code in the contract does not compile until it has a message. */
const ERROR_MESSAGES: Record<BudgetErrorCode, (limit?: number) => string> = {
  budget_limit_reached: (limit) => m.budget_limit_reached({ limit: limit ?? 0 }),
  budget_exists: () => m.budgets_error_exists(),
  category_not_found: () => m.budgets_error_category_not_found(),
  budget_not_found: () => m.budgets_error_not_found(),
  validation_error: () => m.budgets_error_limit_invalid(),
  service_unavailable: () => m.budgets_error_unavailable(),
  // The session is valid but the two processes disagree about the shared
  // secret: nothing the user can act on.
  unauthorized: () => m.budgets_error_generic(),
};

function errorMessage(code: BudgetErrorCode | undefined, limit?: number): string {
  return code ? ERROR_MESSAGES[code](limit) : m.budgets_error_generic();
}

/** "Food › Groceries" for a sub-category, so equal names stay distinguishable. */
function categoryPath(category: CategoryRow, byId: Map<string, CategoryRow>): string {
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

// --- Budget row ---

function BudgetRow({
  budget,
  includesSubcategories,
  onEdit,
  onDelete,
}: {
  budget: Budget;
  includesSubcategories: boolean;
  onEdit: (budget: Budget) => void;
  onDelete: (budget: Budget) => void;
}) {
  const isOver = budget.state === "over";
  const isNear = budget.state === "near_limit";

  return (
    <li
      className="px-4 py-4"
      data-testid="budget-row"
      data-state={budget.state}
      data-category={budget.categoryName}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <CategoryBadge name={budget.categoryName} color={budget.categoryColor} />
        {includesSubcategories && (
          <span className="text-xs text-muted-foreground">
            {m.budgets_includes_subcategories()}
          </span>
        )}
        {/* State as text, not only as colour. */}
        {isOver ? (
          <Badge variant="destructive" data-testid="budget-state">
            {m.budgets_state_over({ amount: money(-budget.leftMinor) })}
          </Badge>
        ) : isNear ? (
          <Badge
            variant="outline"
            className="border-amber-500/50 text-amber-600"
            data-testid="budget-state"
          >
            {m.budgets_state_near_limit()}
          </Badge>
        ) : (
          <Badge variant="secondary" data-testid="budget-state">
            {m.budgets_state_ok()}
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-1">
          <EditButton onClick={() => onEdit(budget)} data-testid="edit-budget" />
          <DeleteButton
            onClick={() => onDelete(budget)}
            data-testid="delete-budget"
          />
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={m.budgets_progress_label({
          category: budget.categoryName,
          percent: budget.percentUsed,
        })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(budget.percentUsed, 100)}
        aria-valuetext={`${budget.percentUsed}%`}
        className="mt-3 h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            isOver ? "bg-destructive" : isNear ? "bg-amber-500" : "bg-primary",
          )}
          style={{ width: `${Math.min(budget.percentUsed, 100)}%` }}
        />
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">
            {m.budgets_limit_column()}
          </dt>
          <dd className="tabular-nums" data-testid="budget-limit">
            {money(budget.limitMinor)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            {m.budgets_spent_column()}
          </dt>
          <dd className="tabular-nums" data-testid="budget-spent">
            {money(budget.spentMinor)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            {m.budgets_left_column()}
          </dt>
          <dd
            className={cn("tabular-nums", isOver && "text-destructive font-medium")}
            data-testid="budget-left"
          >
            {money(budget.leftMinor)}
          </dd>
        </div>
      </dl>
    </li>
  );
}

// --- Add / change form ---

function BudgetForm({
  isOpen,
  editingBudget,
  categoryOptions,
  isSubmitting,
  error,
  onClose,
  onSubmit,
}: {
  isOpen: boolean;
  editingBudget: Budget | null;
  /** Categories that do not have a budget yet. */
  categoryOptions: { id: string; label: string }[];
  isSubmitting: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (data: { categoryId: string; limitMinor: number }) => void;
}) {
  const [categoryId, setCategoryId] = useState("");
  const [limit, setLimit] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setCategoryId(editingBudget?.categoryId ?? "");
      setLimit(editingBudget ? formatMoney(editingBudget.limitMinor) : "");
      setValidationError(null);
    }
  }, [isOpen, editingBudget]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBudget && !categoryId) {
      setValidationError(m.budgets_error_category_required());
      return;
    }
    const limitMinor = parseAmountToMinor(limit);
    if (limitMinor === null || limitMinor <= 0) {
      setValidationError(m.budgets_error_limit_invalid());
      return;
    }
    if (limitMinor > MAX_LIMIT_MINOR) {
      setValidationError(m.budgets_error_limit_too_large());
      return;
    }
    setValidationError(null);
    onSubmit({ categoryId, limitMinor });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {editingBudget ? m.budgets_edit_title() : m.budgets_add_title()}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div>
            <Label htmlFor="budget-category" className="mb-1">
              {m.budgets_category_label()}
            </Label>
            {editingBudget ? (
              // The category of a budget cannot change: remove it and add
              // another instead.
              <Select id="budget-category" value={editingBudget.categoryId} disabled>
                <SelectItem value={editingBudget.categoryId}>
                  {editingBudget.categoryName}
                </SelectItem>
              </Select>
            ) : (
              <Select
                id="budget-category"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <SelectItem value="">{m.budgets_choose_category()}</SelectItem>
                {categoryOptions.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </Select>
            )}
          </div>

          <div>
            <Label htmlFor="budget-limit" className="mb-1">
              {m.budgets_limit_label({ currency: m.analytics_currency() })}
            </Label>
            <Input
              id="budget-limit"
              type="text"
              inputMode="decimal"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              placeholder={m.budgets_limit_placeholder()}
              autoFocus={!!editingBudget}
            />
          </div>

          {(validationError || error) && (
            <div className="text-destructive text-sm" role="alert">
              {validationError || error}
            </div>
          )}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isSubmitting}
            >
              {m.cancel()}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? m.saving()
                : editingBudget
                  ? m.save_changes()
                  : m.budgets_add()}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Main page ---

function BudgetsPage() {
  const { user } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const getBudgetsFn = useServerFn(getBudgets);
  const createBudgetFn = useServerFn(createBudget);
  const updateBudgetFn = useServerFn(updateBudget);
  const deleteBudgetFn = useServerFn(deleteBudget);
  const getCategoriesFn = useServerFn(getCategories);

  // Spending changes on other pages (transactions, imports, receipts), so
  // this query always refetches on mount instead of every one of those pages
  // having to invalidate it.
  const {
    data,
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useQuery({
    queryKey: BUDGETS_QUERY_KEY,
    queryFn: () => getBudgetsFn(),
    refetchOnMount: "always",
    staleTime: 0,
  });

  const { data: categories = [] } = useQuery({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: () => getCategoriesFn(),
    refetchOnMount: "always",
    staleTime: 0,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: BUDGETS_QUERY_KEY });
    // The categories list carries a "has a budget" flag.
    queryClient.invalidateQueries({ queryKey: CATEGORIES_QUERY_KEY });
  };

  const createMutation = useMutation({
    mutationFn: (input: { categoryId: string; limitMinor: number }) =>
      createBudgetFn({ data: input }),
    onSuccess: invalidate,
  });
  const updateMutation = useMutation({
    mutationFn: (input: { id: string; limitMinor: number }) =>
      updateBudgetFn({ data: input }),
    onSuccess: invalidate,
  });
  const deleteMutation = useMutation({
    mutationFn: (input: { id: string }) => deleteBudgetFn({ data: input }),
    onSuccess: invalidate,
  });

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingBudget, setEditingBudget] = useState<Budget | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Budget | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const unavailable = isError || (data !== undefined && "error" in data);
  const list: BudgetList | null =
    data !== undefined && !("error" in data) ? data : null;
  const budgets = list?.budgets ?? [];
  const usage = list?.usage ?? null;

  const categoriesById = new Map(categories.map((c) => [c.id, c]));
  const parentIds = new Set(categories.map((c) => c.parent_id).filter(Boolean));
  const budgetedCategoryIds = new Set(budgets.map((b) => b.categoryId));
  const categoryOptions = categories
    .filter((c) => !budgetedCategoryIds.has(c.id))
    .map((c) => ({ id: c.id, label: categoryPath(c, categoriesById) }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const atCap = usage !== null && usage.max !== null && usage.count >= usage.max;
  const overCap = usage !== null && usage.max !== null && usage.count > usage.max;
  const canAdd = list !== null && !atCap && categoryOptions.length > 0;

  const closeForm = () => {
    setIsFormOpen(false);
    setEditingBudget(null);
    setFormError(null);
  };

  const handleSubmit = async (input: { categoryId: string; limitMinor: number }) => {
    setFormError(null);
    try {
      const result = editingBudget
        ? await updateMutation.mutateAsync({
            id: editingBudget.id,
            limitMinor: input.limitMinor,
          })
        : await createMutation.mutateAsync(input);
      if ("error" in result) {
        const limit =
          "limit" in result && typeof result.limit === "number"
            ? result.limit
            : undefined;
        setFormError(errorMessage(result.code, limit));
        return;
      }
      closeForm();
    } catch {
      setFormError(m.budgets_error_generic());
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      const result = await deleteMutation.mutateAsync({ id: deleting.id });
      // A budget that is already gone is what the user asked for.
      if ("error" in result && result.code !== "budget_not_found") {
        setDeleteError(errorMessage(result.code));
        return;
      }
      if ("error" in result) invalidate();
      setDeleting(null);
    } catch {
      setDeleteError(m.budgets_error_generic());
    }
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-line/50 bg-header-bg/80 backdrop-blur-sm">
        <div className="page-wrap py-4 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold display-title">{m.budgets_title()}</h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              {list
                ? m.budgets_subtitle({ month: monthLabel(list.month) })
                : m.budgets_title()}
            </p>
          </div>
          <Button
            onClick={() => {
              setEditingBudget(null);
              setFormError(null);
              setIsFormOpen(true);
            }}
            disabled={!canAdd}
          >
            {m.budgets_add()}
          </Button>
        </div>
      </header>

      <main className="page-wrap py-8 space-y-4">
        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <div className="flex flex-col items-center gap-3">
              <div className="size-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-sm text-muted-foreground">{m.loading()}</span>
            </div>
          </div>
        ) : unavailable || !list || !usage ? (
          <div
            className="flex flex-col items-center justify-center py-16 text-center"
            role="alert"
            data-testid="budgets-unavailable"
          >
            <h2 className="text-base font-medium mb-1">
              {m.budgets_unavailable_title()}
            </h2>
            <p className="text-sm text-muted-foreground mb-4 max-w-sm">
              {m.budgets_unavailable_body()}
            </p>
            <Button variant="outline" onClick={() => refetch()} disabled={isFetching}>
              {m.budgets_retry()}
            </Button>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground" data-testid="budgets-usage">
              {usage.max === null
                ? m.budgets_usage_unlimited({ count: usage.count })
                : m.budgets_usage({ count: usage.count, max: usage.max })}
            </p>

            {atCap && usage.max !== null && (
              <div
                className="p-3 rounded-md bg-amber-500/10 text-amber-700 text-sm"
                data-testid="budgets-cap-banner"
              >
                {overCap
                  ? m.budgets_over_cap_banner({ limit: usage.max })
                  : m.budgets_cap_banner({ limit: usage.max })}{" "}
                <Link to="/billing" className="font-medium underline">
                  {m.budgets_upgrade_link()}
                </Link>
              </div>
            )}

            {/* Over-budget emails go only to a verified address (docs/adr/0002).
                Say so here, or an unverified user silently gets none. */}
            {user && !user.emailVerified && (
              <p
                className="p-3 rounded-md bg-muted text-sm text-muted-foreground"
                data-testid="budgets-verify-notice"
              >
                {m.budgets_verify_notice()}
              </p>
            )}

            {categories.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="budgets-no-categories">
                {m.budgets_no_categories()}{" "}
                <Link to="/categories" className="font-medium underline">
                  {m.budgets_no_categories_link()}
                </Link>
              </p>
            ) : (
              !atCap &&
              categoryOptions.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {m.budgets_all_budgeted()}
                </p>
              )
            )}

            {budgets.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <h2 className="text-base font-medium mb-1">
                  {m.budgets_empty_title()}
                </h2>
                <p className="text-sm text-muted-foreground max-w-sm">
                  {m.budgets_empty_body()}
                </p>
              </div>
            ) : (
              <ul className="island-shell rounded-xl overflow-hidden divide-y divide-line/30">
                {budgets.map((budget) => (
                  <BudgetRow
                    key={budget.id}
                    budget={budget}
                    includesSubcategories={parentIds.has(budget.categoryId)}
                    onEdit={(b) => {
                      setEditingBudget(b);
                      setFormError(null);
                      setIsFormOpen(true);
                    }}
                    onDelete={(b) => {
                      setDeleting(b);
                      setDeleteError(null);
                    }}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </main>

      <BudgetForm
        isOpen={isFormOpen}
        editingBudget={editingBudget}
        categoryOptions={categoryOptions}
        isSubmitting={createMutation.isPending || updateMutation.isPending}
        error={formError}
        onClose={closeForm}
        onSubmit={handleSubmit}
      />

      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            setDeleteError(null);
          }
        }}
      >
        <AlertDialogContent className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{m.budgets_delete_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {m.budgets_delete_confirm({ name: deleting?.categoryName ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <div
              className="text-destructive text-sm p-3 rounded-md bg-destructive/10"
              role="alert"
            >
              {deleteError}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.cancel()}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                // Keep the dialog open until the removal has succeeded.
                e.preventDefault();
                void handleDelete();
              }}
            >
              {m.budgets_remove()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
