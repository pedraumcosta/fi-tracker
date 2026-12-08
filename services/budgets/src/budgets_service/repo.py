"""Database access. Every function takes the user id and filters by it:
there is no query here that can return or change another user's rows."""

from dataclasses import dataclass
from datetime import date, datetime

from sqlalchemy import Connection, Text, cast, delete, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from budgets_service.tables import (
    budget_alerts,
    budgets,
    categories,
    subscriptions,
    transactions,
    users,
)

# Stripe statuses that keep Pro entitlements; mirrors ENTITLED_STATUSES in the
# Node app's src/server/billing.server.ts.
ENTITLED_STATUSES = frozenset({"active", "trialing", "past_due"})


@dataclass(frozen=True)
class CategoryRow:
    id: str
    name: str
    parent_id: str | None
    color: str | None


@dataclass(frozen=True)
class BudgetRow:
    id: str
    category_id: str
    limit_minor: int


def list_categories(conn: Connection, user_id: str) -> list[CategoryRow]:
    rows = conn.execute(
        select(
            categories.c.id, categories.c.name, categories.c.parent_id, categories.c.color
        ).where(categories.c.user_id == user_id)
    )
    return [CategoryRow(r.id, r.name, r.parent_id, r.color) for r in rows]


def category_exists(conn: Connection, user_id: str, category_id: str) -> bool:
    row = conn.execute(
        select(categories.c.id)
        .where(categories.c.id == category_id, categories.c.user_id == user_id)
        .limit(1)
    ).first()
    return row is not None


def spending_by_category(conn: Connection, user_id: str, start: date, end: date) -> dict[str, int]:
    """Spending per category for dates in [start, end).

    Only spending counts: transactions with a negative amount, summed as
    absolute values. Income and refunds (positive amounts) are ignored, and so
    is uncategorized spending.
    """
    rows = conn.execute(
        select(
            transactions.c.category_id,
            func.coalesce(func.sum(func.abs(transactions.c.amount_minor)), 0).label("spent"),
        )
        .where(
            transactions.c.user_id == user_id,
            transactions.c.amount_minor < 0,
            transactions.c.category_id.is_not(None),
            transactions.c.date >= start,
            transactions.c.date < end,
        )
        .group_by(transactions.c.category_id)
    )
    return {r.category_id: int(r.spent) for r in rows}


def list_budgets(conn: Connection, user_id: str) -> list[BudgetRow]:
    rows = conn.execute(
        select(budgets.c.id, budgets.c.category_id, budgets.c.limit_minor).where(
            budgets.c.user_id == user_id
        )
    )
    return [BudgetRow(r.id, r.category_id, r.limit_minor) for r in rows]


def get_budget(conn: Connection, user_id: str, budget_id: str) -> BudgetRow | None:
    row = conn.execute(
        select(budgets.c.id, budgets.c.category_id, budgets.c.limit_minor)
        .where(budgets.c.id == budget_id, budgets.c.user_id == user_id)
        .limit(1)
    ).first()
    return BudgetRow(row.id, row.category_id, row.limit_minor) if row else None


def budget_for_category(conn: Connection, user_id: str, category_id: str) -> BudgetRow | None:
    row = conn.execute(
        select(budgets.c.id, budgets.c.category_id, budgets.c.limit_minor)
        .where(budgets.c.user_id == user_id, budgets.c.category_id == category_id)
        .limit(1)
    ).first()
    return BudgetRow(row.id, row.category_id, row.limit_minor) if row else None


def count_budgets(conn: Connection, user_id: str) -> int:
    return int(
        conn.execute(
            select(func.count()).select_from(budgets).where(budgets.c.user_id == user_id)
        ).scalar_one()
    )


def lock_user(conn: Connection, user_id: str) -> bool:
    """Take a row lock on the user for the rest of the transaction.

    Serializes budget creation per user, so two parallel requests cannot both
    pass the plan-cap count. Returns False when the user does not exist.
    """
    row = conn.execute(select(users.c.id).where(users.c.id == user_id).with_for_update()).first()
    return row is not None


def insert_budget(
    conn: Connection,
    *,
    budget_id: str,
    user_id: str,
    category_id: str,
    limit_minor: int,
    now: datetime,
) -> None:
    conn.execute(
        insert(budgets).values(
            id=budget_id,
            user_id=user_id,
            category_id=category_id,
            limit_minor=limit_minor,
            created_at=now,
            updated_at=now,
        )
    )


def update_budget_limit(
    conn: Connection, user_id: str, budget_id: str, limit_minor: int, now: datetime
) -> bool:
    result = conn.execute(
        update(budgets)
        .where(budgets.c.id == budget_id, budgets.c.user_id == user_id)
        .values(limit_minor=limit_minor, updated_at=now)
    )
    return result.rowcount > 0


def delete_budget(conn: Connection, user_id: str, budget_id: str) -> bool:
    result = conn.execute(
        delete(budgets).where(budgets.c.id == budget_id, budgets.c.user_id == user_id)
    )
    return result.rowcount > 0


def effective_plan(conn: Connection, user_id: str) -> str:
    """ "pro" only while the mirrored Stripe status is entitled; no
    subscription row means "free". Same rule as getEffectivePlan in the Node
    app."""
    row = conn.execute(
        select(cast(subscriptions.c.plan, Text).label("plan"), subscriptions.c.status)
        .where(subscriptions.c.user_id == user_id)
        .limit(1)
    ).first()
    if row is not None and row.plan == "pro" and row.status in ENTITLED_STATUSES:
        return "pro"
    return "free"


def verified_email(conn: Connection, user_id: str) -> str | None:
    """The user's address if it is verified, else None. Same rule as
    isEmailVerified in the Node app: an address and a verification time."""
    row = conn.execute(
        select(users.c.email, users.c.email_verified_at).where(users.c.id == user_id).limit(1)
    ).first()
    if row is None or not row.email or row.email_verified_at is None:
        return None
    return str(row.email)


def claim_alert(
    conn: Connection,
    *,
    alert_id: str,
    user_id: str,
    category_id: str,
    month: str,
    spent_minor: int,
    limit_minor: int,
    now: datetime,
) -> bool:
    """Insert the ledger row for (user, category, month). True when this
    transaction now holds it; False when an alert already exists.

    A concurrent transaction that inserted the same key and has not finished
    makes this statement wait: it then returns False if the other committed,
    or inserts if the other rolled back.
    """
    row = conn.execute(
        pg_insert(budget_alerts)
        .values(
            id=alert_id,
            user_id=user_id,
            category_id=category_id,
            month=month,
            spent_minor=spent_minor,
            limit_minor=limit_minor,
            sent_at=now,
        )
        .on_conflict_do_nothing(
            index_elements=[
                budget_alerts.c.user_id,
                budget_alerts.c.category_id,
                budget_alerts.c.month,
            ]
        )
        .returning(budget_alerts.c.id)
    ).first()
    return row is not None
