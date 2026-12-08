"""HTTP API of the budgets service."""

from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import Connection, Engine, text

from budgets_service import alerts, service
from budgets_service.auth import current_user_id
from budgets_service.config import Settings
from budgets_service.db import get_connection
from budgets_service.email import CaptureSender, EmailSender
from budgets_service.logging import get_logger
from budgets_service.schemas import (
    AlertEvaluation,
    BudgetCreate,
    BudgetList,
    BudgetOut,
    BudgetUpdate,
)

router = APIRouter()


def get_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_now(request: Request) -> datetime:
    """The current time. Tests replace `app.state.clock` to pin the month."""
    clock: Callable[[], datetime] | None = getattr(request.app.state, "clock", None)
    return clock() if clock else datetime.now(UTC)


def get_engine(request: Request) -> Engine:
    engine: Engine = request.app.state.engine
    return engine


def get_sender(request: Request) -> EmailSender:
    sender: EmailSender = request.app.state.email_sender
    return sender


def _evaluate_after_budget_change(
    engine: Engine, user_id: str, now: datetime, sender: EmailSender, settings: Settings
) -> None:
    """Check for over-budget alerts after a budget was created or its limit
    changed. The budget change is already committed; a failure here is logged
    and never fails the request."""
    try:
        alerts.evaluate_user(
            engine, user_id, now=now, sender=sender, app_base_url=settings.app_base_url
        )
    except Exception:
        get_logger().exception("alert evaluation failed", user_id=user_id)


@router.get("/health")
def health() -> dict[str, str]:
    """Liveness: the process is up."""
    return {"status": "ok"}


@router.get("/health/ready")
def ready(conn: Connection = Depends(get_connection)) -> dict[str, str]:
    """Readiness: the database answers."""
    conn.execute(text("SELECT 1"))
    return {"status": "ready"}


@router.get("/budgets", response_model=BudgetList)
def list_budgets(
    user_id: str = Depends(current_user_id),
    conn: Connection = Depends(get_connection),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> BudgetList:
    return service.list_budgets(conn, user_id, now=now, free_max_budgets=settings.free_max_budgets)


@router.post("/budgets", response_model=BudgetOut, status_code=201)
def create_budget(
    body: BudgetCreate,
    user_id: str = Depends(current_user_id),
    engine: Engine = Depends(get_engine),
    sender: EmailSender = Depends(get_sender),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> BudgetOut:
    # Three steps, each in its own transaction: the change, the alert check
    # (which must see the committed budget), then the read for the response.
    with engine.begin() as conn:
        budget_id = service.create_budget(
            conn,
            user_id,
            category_id=body.category_id,
            limit_minor=body.limit_minor,
            now=now,
            free_max_budgets=settings.free_max_budgets,
        )
    _evaluate_after_budget_change(engine, user_id, now, sender, settings)
    with engine.begin() as conn:
        return service.get_budget_status(
            conn, user_id, budget_id, now=now, free_max_budgets=settings.free_max_budgets
        )


@router.patch("/budgets/{budget_id}", response_model=BudgetOut)
def update_budget(
    budget_id: str,
    body: BudgetUpdate,
    user_id: str = Depends(current_user_id),
    engine: Engine = Depends(get_engine),
    sender: EmailSender = Depends(get_sender),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> BudgetOut:
    with engine.begin() as conn:
        service.update_budget_limit(conn, user_id, budget_id, limit_minor=body.limit_minor, now=now)
    _evaluate_after_budget_change(engine, user_id, now, sender, settings)
    with engine.begin() as conn:
        return service.get_budget_status(
            conn, user_id, budget_id, now=now, free_max_budgets=settings.free_max_budgets
        )


@router.delete("/budgets/{budget_id}", status_code=204)
def delete_budget(
    budget_id: str,
    user_id: str = Depends(current_user_id),
    conn: Connection = Depends(get_connection),
) -> Response:
    service.delete_budget(conn, user_id, budget_id)
    return Response(status_code=204)


@router.post("/internal/alerts/evaluate", response_model=AlertEvaluation)
def evaluate_alerts(
    user_id: str = Depends(current_user_id),
    engine: Engine = Depends(get_engine),
    sender: EmailSender = Depends(get_sender),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> AlertEvaluation:
    """Called by the Node app after a committed write that can move spending.
    Idempotent: calling it again sends nothing new."""
    result = alerts.evaluate_user(
        engine, user_id, now=now, sender=sender, app_base_url=settings.app_base_url
    )
    return AlertEvaluation(over=result.over, sent=result.sent, failed=result.failed)


test_router = APIRouter()


@test_router.get("/test/emails")
def captured_emails(request: Request, to: str | None = None) -> dict[str, list[dict[str, str]]]:
    """Test mode only (the router is not mounted otherwise): the emails the
    in-memory provider captured, like the Node app's /test-emails. `to`
    filters by recipient, which parallel tests need."""
    sender = request.app.state.email_sender
    return {"emails": sender.as_json(to) if isinstance(sender, CaptureSender) else []}
