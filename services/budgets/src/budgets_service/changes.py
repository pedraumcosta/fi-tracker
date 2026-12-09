"""Changing a budget: the write, the alert check, and the status to answer with.

Creating a budget or changing its limit can put it over budget at once (the
category may already have spending). So a change is three steps, each in its
own database transaction, in this order:

1. the write, committed;
2. the alert check, which must see the committed budget, and whose failure
   is logged and never fails the change (docs/adr/0002);
3. a fresh read of the budget's status.

This module is the one place that knows that order. The HTTP handlers call
it and translate nothing but HTTP; any future way of changing a budget gets
the same behaviour by calling it too.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Connection, Engine

from budgets_service import alerts, service
from budgets_service.email import EmailSender
from budgets_service.logging import get_logger
from budgets_service.schemas import BudgetOut


@dataclass(frozen=True)
class ChangeContext:
    """What a change needs besides its own input."""

    engine: Engine
    sender: EmailSender
    now: datetime
    free_max_budgets: int
    app_base_url: str


def create_budget(
    ctx: ChangeContext, user_id: str, *, category_id: str, limit_minor: int
) -> BudgetOut:
    """Create a budget and return its status. Raises the `errors` the rules
    in `service.create_budget` raise; nothing is written then, and no alert
    check runs."""
    return _change(
        ctx,
        user_id,
        lambda conn: service.create_budget(
            conn,
            user_id,
            category_id=category_id,
            limit_minor=limit_minor,
            now=ctx.now,
            free_max_budgets=ctx.free_max_budgets,
        ),
    )


def change_limit(
    ctx: ChangeContext, user_id: str, budget_id: str, *, limit_minor: int
) -> BudgetOut:
    """Change a budget's limit and return its status."""

    def write(conn: Connection) -> str:
        service.update_budget_limit(conn, user_id, budget_id, limit_minor=limit_minor, now=ctx.now)
        return budget_id

    return _change(ctx, user_id, write)


def _change(ctx: ChangeContext, user_id: str, write: Callable[[Connection], str]) -> BudgetOut:
    with ctx.engine.begin() as conn:
        budget_id = write(conn)

    try:
        alerts.evaluate_user(
            ctx.engine, user_id, now=ctx.now, sender=ctx.sender, app_base_url=ctx.app_base_url
        )
    except Exception:
        get_logger().exception("alert evaluation failed", user_id=user_id)

    with ctx.engine.begin() as conn:
        return service.get_budget_status(
            conn, user_id, budget_id, now=ctx.now, free_max_budgets=ctx.free_max_budgets
        )
