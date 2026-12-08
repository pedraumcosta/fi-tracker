"""Over-budget alerts (docs/adr/0002).

One idempotent evaluator. It is called after every write that can move
spending (by the Node app) and after a budget is created or its limit changes
(by this service). Reads never call it, and there is no timer.

"At most one email per budget per month" rests on the ledger row for
(user, category, month): the row is inserted and the email is sent inside one
database transaction. A failed send rolls the row back, so the next
evaluation tries again.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Engine

from budgets_service import repo, service
from budgets_service.domain import BudgetMonth, budget_month
from budgets_service.email import EmailMessage, EmailSender
from budgets_service.logging import get_logger
from budgets_service.schemas import BudgetOut


@dataclass(frozen=True)
class Evaluation:
    over: int  # budgets over their limit this month
    sent: int  # emails sent by this evaluation
    failed: int  # sends that failed; they are retried by the next evaluation


def format_amount(minor: int) -> str:
    """Minor units as a plain decimal ("12.34"), without float arithmetic."""
    sign = "-" if minor < 0 else ""
    whole, cents = divmod(abs(minor), 100)
    return f"{sign}{whole}.{cents:02d}"


def build_message(
    to: str, budget: BudgetOut, month: BudgetMonth, app_base_url: str
) -> EmailMessage:
    over_by = budget.spent_minor - budget.limit_minor
    return EmailMessage(
        to=to,
        subject=f"You are over your {budget.category_name} budget",
        text=(
            f"You have gone over your monthly budget for {budget.category_name}.\n"
            "\n"
            f"Month: {month.label}\n"
            f"Limit: {format_amount(budget.limit_minor)}\n"
            f"Spent: {format_amount(budget.spent_minor)}\n"
            f"Over by: {format_amount(over_by)}\n"
            "\n"
            f"See your budgets: {app_base_url}/budgets\n"
            "\n"
            "You get this email at most once a month for each budget."
        ),
    )


def idempotency_key(user_id: str, category_id: str, month: BudgetMonth) -> str:
    """The ledger key, so the email provider can recognise a repeat."""
    return f"budget-alert/{user_id}/{category_id}/{month.label}"


def evaluate_user(
    engine: Engine,
    user_id: str,
    *,
    now: datetime,
    sender: EmailSender,
    app_base_url: str,
) -> Evaluation:
    """Send the over-budget email for each of the user's budgets that is over
    its limit in the current budget month and has no alert yet this month.

    Safe to call at any time and from several requests at once. It never
    raises for a failed send: the failure is logged and counted.
    """
    month = budget_month(now)
    with engine.begin() as conn:
        to = repo.verified_email(conn, user_id)
        if to is None:
            # Unverified address: nothing is sent and no ledger row is
            # written, so the alert can still go out once it is verified.
            return Evaluation(over=0, sent=0, failed=0)
        over = [b for b in service.budget_statuses(conn, user_id, month) if b.state == "over"]

    log = get_logger()
    sent = failed = 0
    for budget in over:
        try:
            # One transaction per budget: commit on a successful send, roll
            # back (and so release the ledger row) on a failed one.
            with engine.begin() as conn:
                claimed = repo.claim_alert(
                    conn,
                    alert_id=str(uuid.uuid4()),
                    user_id=user_id,
                    category_id=budget.category_id,
                    month=month.label,
                    spent_minor=budget.spent_minor,
                    limit_minor=budget.limit_minor,
                    now=now,
                )
                if not claimed:
                    continue
                sender.send(
                    build_message(to, budget, month, app_base_url),
                    idempotency_key=idempotency_key(user_id, budget.category_id, month),
                )
            sent += 1
            log.info(
                "budget alert sent",
                user_id=user_id,
                category_id=budget.category_id,
                month=month.label,
            )
        except Exception:
            failed += 1
            log.exception(
                "budget alert failed",
                user_id=user_id,
                category_id=budget.category_id,
                month=month.label,
            )
    return Evaluation(over=len(over), sent=sent, failed=failed)
