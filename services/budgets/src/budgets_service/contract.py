"""The HTTP contract with the Node app, as data.

`contract.json` (next to pyproject.toml) is this module's output, committed.
Both sides test against it:

- here, `tests/test_contract.py` fails when the file is out of date;
- in the Node app, `tests/budgets-contract.test.ts` fails when its error
  codes, limits or response parsing disagree with the file.

So a change to an error code, a response field or a bound cannot reach a user
as a silent mismatch: one of the two test suites fails first. Regenerate with

    uv run python -m budgets_service.contract

The same idea as the schema contract test and the shared token vector
(docs/adr/0001).
"""

import json
from pathlib import Path
from typing import Any, get_args

from pydantic import BaseModel

from budgets_service.domain import BudgetState
from budgets_service.errors import ERROR_CODES
from budgets_service.repo import ENTITLED_STATUSES
from budgets_service.schemas import (
    MAX_LIMIT_MINOR,
    AlertEvaluation,
    BudgetCreate,
    BudgetList,
    BudgetOut,
    BudgetUpdate,
    BudgetUsage,
)

CONTRACT_PATH = Path(__file__).resolve().parents[2] / "contract.json"

# A response of every shape, for the Node app to parse in its own test.
EXAMPLE = BudgetList(
    month="2026-07",
    budgets=[
        BudgetOut(
            id="b-1",
            category_id="c-1",
            category_name="Groceries",
            category_color="#22c55e",
            limit_minor=10_000,
            spent_minor=12_550,
            left_minor=-2_550,
            percent_used=125,
            state="over",
        ),
        BudgetOut(
            id="b-2",
            category_id="c-2",
            category_name="Transport",
            category_color=None,
            limit_minor=5_000,
            spent_minor=0,
            left_minor=5_000,
            percent_used=0,
            state="ok",
        ),
    ],
    usage=BudgetUsage(plan="free", count=2, max=3),
)


def _fields(model: type[BaseModel]) -> list[str]:
    return sorted(model.model_fields)


def build_contract() -> dict[str, Any]:
    return {
        "error_codes": sorted(ERROR_CODES),
        "max_limit_minor": MAX_LIMIT_MINOR,
        "budget_states": list(get_args(BudgetState)),
        "plans": list(get_args(BudgetUsage.model_fields["plan"].annotation)),
        # Subscription statuses that keep Pro. The Node app applies the same
        # list to the same rows for its own limits (billing.server.ts).
        "entitled_statuses": sorted(ENTITLED_STATUSES),
        "fields": {
            "budget": _fields(BudgetOut),
            "budget_list": _fields(BudgetList),
            "usage": _fields(BudgetUsage),
            "create_budget": _fields(BudgetCreate),
            "update_budget": _fields(BudgetUpdate),
            "alert_evaluation": _fields(AlertEvaluation),
        },
        "example_budget_list": EXAMPLE.model_dump(mode="json"),
    }


def render() -> str:
    return json.dumps(build_contract(), indent=2) + "\n"


if __name__ == "__main__":
    CONTRACT_PATH.write_text(render())
    print(f"wrote {CONTRACT_PATH}")
