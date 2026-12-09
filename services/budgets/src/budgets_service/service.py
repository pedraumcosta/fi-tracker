"""Budget rules, expressed against a connection.

Each function runs inside the caller's transaction and never commits. Reads
and deletes are one transaction per request. Creating a budget and changing a
limit are sequenced by `changes.py`, which commits the write before the alert
check.
"""

import uuid
from datetime import datetime
from typing import Literal, cast

from sqlalchemy import Connection
from sqlalchemy.exc import IntegrityError

from budgets_service import errors, repo
from budgets_service.domain import (
    BudgetMonth,
    budget_month,
    budget_state,
    percent_used,
    roll_up_spend,
)
from budgets_service.schemas import BudgetList, BudgetOut, BudgetUsage

# Postgres error class 23: integrity constraint violation.
FOREIGN_KEY_VIOLATION = "23503"


def _max_budgets(plan: str, free_max_budgets: int) -> int | None:
    return None if plan == "pro" else free_max_budgets


def budget_statuses(conn: Connection, user_id: str, month: BudgetMonth) -> list[BudgetOut]:
    """The user's budgets with limit, spent, left and state for one budget
    month, sorted by category name. Read-only."""
    categories = repo.list_categories(conn, user_id)
    by_id = {c.id: c for c in categories}
    spent = roll_up_spend(
        {c.id: c.parent_id for c in categories},
        repo.spending_by_category(conn, user_id, month.start, month.end),
    )

    out: list[BudgetOut] = []
    for budget in repo.list_budgets(conn, user_id):
        category = by_id.get(budget.category_id)
        if category is None:
            # Cannot happen while the foreign key holds; skip rather than fail.
            continue
        spent_minor = spent.get(budget.category_id, 0)
        out.append(
            BudgetOut(
                id=budget.id,
                category_id=budget.category_id,
                category_name=category.name,
                category_color=category.color,
                limit_minor=budget.limit_minor,
                spent_minor=spent_minor,
                left_minor=budget.limit_minor - spent_minor,
                percent_used=percent_used(spent_minor, budget.limit_minor),
                state=budget_state(spent_minor, budget.limit_minor),
            )
        )
    out.sort(key=lambda b: (b.category_name.casefold(), b.id))
    return out


def list_budgets(
    conn: Connection, user_id: str, *, now: datetime, free_max_budgets: int
) -> BudgetList:
    """All of the user's budgets with their status for the current budget month."""
    month = budget_month(now)
    out = budget_statuses(conn, user_id, month)

    plan = repo.effective_plan(conn, user_id)
    return BudgetList(
        month=month.label,
        budgets=out,
        usage=BudgetUsage(
            plan=cast(Literal["free", "pro"], plan),
            count=len(out),
            max=_max_budgets(plan, free_max_budgets),
        ),
    )


def create_budget(
    conn: Connection,
    user_id: str,
    *,
    category_id: str,
    limit_minor: int,
    now: datetime,
    free_max_budgets: int,
) -> str:
    """Create a budget and return its id.

    The plan cap is enforced atomically: the user's row is locked first, so
    two parallel requests are serialized and cannot both pass the count.
    Above the cap only creation is blocked; existing budgets are never touched.
    """
    if not repo.lock_user(conn, user_id):
        raise errors.unauthorized("Unknown user")
    if not repo.category_exists(conn, user_id, category_id):
        raise errors.category_not_found()
    if repo.budget_for_category(conn, user_id, category_id) is not None:
        raise errors.budget_exists()

    cap = _max_budgets(repo.effective_plan(conn, user_id), free_max_budgets)
    if cap is not None and repo.count_budgets(conn, user_id) >= cap:
        raise errors.budget_limit_reached(cap)

    budget_id = str(uuid.uuid4())
    try:
        repo.insert_budget(
            conn,
            budget_id=budget_id,
            user_id=user_id,
            category_id=category_id,
            limit_minor=limit_minor,
            now=now,
        )
    except IntegrityError as exc:
        # Two constraints can refuse the insert. The foreign key: the Node app
        # deleted the category after the check above. The unique key
        # (user, category): the last line of defence should anything bypass
        # the lock above.
        if getattr(exc.orig, "sqlstate", None) == FOREIGN_KEY_VIOLATION:
            raise errors.category_not_found() from exc
        raise errors.budget_exists() from exc
    return budget_id


def update_budget_limit(
    conn: Connection, user_id: str, budget_id: str, *, limit_minor: int, now: datetime
) -> None:
    if not repo.update_budget_limit(conn, user_id, budget_id, limit_minor, now):
        raise errors.budget_not_found()


def delete_budget(conn: Connection, user_id: str, budget_id: str) -> None:
    if not repo.delete_budget(conn, user_id, budget_id):
        raise errors.budget_not_found()


def get_budget_status(
    conn: Connection, user_id: str, budget_id: str, *, now: datetime, free_max_budgets: int
) -> BudgetOut:
    for budget in list_budgets(conn, user_id, now=now, free_max_budgets=free_max_budgets).budgets:
        if budget.id == budget_id:
            return budget
    raise errors.budget_not_found()
