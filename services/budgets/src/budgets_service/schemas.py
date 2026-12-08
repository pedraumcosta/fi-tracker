"""Request and response shapes of the HTTP API. Amounts are integer minor
units (grosze/cents) everywhere; nothing monetary is a float."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from budgets_service.domain import BudgetState

# The column is a 32-bit integer; keep well inside it.
MAX_LIMIT_MINOR = 2_000_000_000

LimitMinor = Annotated[StrictInt, Field(gt=0, le=MAX_LIMIT_MINOR)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BudgetCreate(_Strict):
    category_id: Annotated[str, Field(min_length=1, max_length=128)]
    limit_minor: LimitMinor


class BudgetUpdate(_Strict):
    limit_minor: LimitMinor


class BudgetOut(BaseModel):
    id: str
    category_id: str
    category_name: str
    category_color: str | None
    limit_minor: int
    spent_minor: int
    # limit - spent; negative when over budget.
    left_minor: int
    # Whole percent of the limit that is spent; can exceed 100.
    percent_used: int
    state: BudgetState


class BudgetUsage(BaseModel):
    plan: Literal["free", "pro"]
    count: int
    # Budgets the plan allows; null means unlimited.
    max: int | None


class BudgetList(BaseModel):
    # The budget month the amounts refer to, "YYYY-MM" (UTC).
    month: str
    budgets: list[BudgetOut]
    usage: BudgetUsage


class AlertEvaluation(BaseModel):
    over: int
    sent: int
    failed: int
