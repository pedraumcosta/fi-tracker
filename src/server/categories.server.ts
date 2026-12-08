import { and, eq, inArray } from "drizzle-orm";
import { db as defaultDb, schema } from "#/db";

//
// Server-only category logic, kept out of categories.functions.ts so it can
// be unit-tested against the in-memory database without a session.

type Db = typeof defaultDb;

export type DeleteCategoryResult = { success: true } | { error: string };

/**
 * Delete one of `userId`'s categories together with all of its descendants.
 * Transactions in the deleted categories are moved to `reassignToCategoryId`
 * when given, otherwise left uncategorized. Budgets on the deleted categories
 * (and their alert ledger rows) are deleted too, with or without
 * reassignment: a limit is never moved onto another category.
 *
 * Ownership is checked before anything is touched: a category that belongs
 * to another user is indistinguishable from one that does not exist. Every
 * statement is scoped to the user and the whole operation is one database
 * transaction, so a failure midway leaves nothing half-deleted.
 */
export async function deleteCategoryForUser(
  userId: string,
  categoryId: string,
  reassignToCategoryId?: string | null,
  db: Db = defaultDb,
): Promise<DeleteCategoryResult> {
  // The user's whole category tree in one query; everything below works on
  // ids taken from this list, so it can only ever name the user's own rows.
  const userCategories = await db
    .select({
      id: schema.categories.id,
      parent_id: schema.categories.parent_id,
    })
    .from(schema.categories)
    .where(eq(schema.categories.user_id, userId));

  if (!userCategories.some((c) => c.id === categoryId)) {
    return { error: "Category not found" };
  }

  // Target plus every descendant (children, grandchildren, ...).
  const childrenByParent = new Map<string, string[]>();
  for (const c of userCategories) {
    if (!c.parent_id) continue;
    const siblings = childrenByParent.get(c.parent_id) ?? [];
    siblings.push(c.id);
    childrenByParent.set(c.parent_id, siblings);
  }
  const idsToDelete: string[] = [];
  const seen = new Set<string>();
  const queue = [categoryId];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    idsToDelete.push(id);
    queue.push(...(childrenByParent.get(id) ?? []));
  }

  if (reassignToCategoryId) {
    // The target must survive the delete: not the category itself, nor one
    // of its descendants.
    if (idsToDelete.includes(reassignToCategoryId)) {
      return {
        error: "Cannot reassign transactions to the category being deleted",
      };
    }
    if (!userCategories.some((c) => c.id === reassignToCategoryId)) {
      return { error: "Reassignment target category does not exist" };
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(schema.transactions)
      .set({ category_id: reassignToCategoryId || null })
      .where(
        and(
          inArray(schema.transactions.category_id, idsToDelete),
          eq(schema.transactions.user_id, userId),
        ),
      );

    // receipt_items carry no user_id; restrict to the user's own receipts.
    await tx
      .update(schema.receipt_items)
      .set({ category_id: null })
      .where(
        and(
          inArray(schema.receipt_items.category_id, idsToDelete),
          inArray(
            schema.receipt_items.receipt_id,
            tx
              .select({ id: schema.receipts.id })
              .from(schema.receipts)
              .where(eq(schema.receipts.user_id, userId)),
          ),
        ),
      );

    await tx
      .delete(schema.categorization_rules)
      .where(
        and(
          inArray(schema.categorization_rules.category_id, idsToDelete),
          eq(schema.categorization_rules.user_id, userId),
        ),
      );

    await tx
      .delete(schema.budget_alerts)
      .where(
        and(
          inArray(schema.budget_alerts.category_id, idsToDelete),
          eq(schema.budget_alerts.user_id, userId),
        ),
      );
    await tx
      .delete(schema.budgets)
      .where(
        and(
          inArray(schema.budgets.category_id, idsToDelete),
          eq(schema.budgets.user_id, userId),
        ),
      );

    await tx
      .delete(schema.categories)
      .where(
        and(
          inArray(schema.categories.id, idsToDelete),
          eq(schema.categories.user_id, userId),
        ),
      );
  });

  return { success: true };
}
