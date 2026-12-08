"""Pure budget rules: no database, no clock, no framework.

Every rule here is recorded in docs/adr/0004-budget-semantics.md and uses the
terms defined in GLOSSARY.md.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Literal

BudgetState = Literal["ok", "near_limit", "over"]

# A budget is "near limit" once spent reaches this share of the limit.
NEAR_LIMIT_PERCENT = 90


@dataclass(frozen=True)
class BudgetMonth:
    """A calendar month in UTC, as a half-open date range [start, end)."""

    label: str  # "YYYY-MM"
    start: date
    end: date  # first day of the next month, exclusive


def budget_month(now: datetime) -> BudgetMonth:
    """The budget month containing `now`. `now` must be timezone-aware; it is
    read in UTC, the same convention as the Node app's monthly quotas."""
    if now.tzinfo is None:
        raise ValueError("budget_month needs a timezone-aware datetime")
    utc = now.astimezone(UTC)
    start = date(utc.year, utc.month, 1)
    end = date(utc.year + 1, 1, 1) if utc.month == 12 else date(utc.year, utc.month + 1, 1)
    return BudgetMonth(label=f"{utc.year:04d}-{utc.month:02d}", start=start, end=end)


def roll_up_spend(
    parent_of: Mapping[str, str | None],
    direct_spend: Mapping[str, int],
) -> dict[str, int]:
    """Total spent per category, including every subcategory at any depth.

    `parent_of` maps each category id to its parent id (None for top level).
    `direct_spend` is what was spent in each category itself.

    Each amount is added to its own category and to every ancestor. Malformed
    data cannot loop forever or double count: a parent cycle is walked once,
    and a parent id that is not one of the user's categories ends the walk.
    """
    totals: dict[str, int] = dict.fromkeys(parent_of, 0)
    for category_id, amount in direct_spend.items():
        if category_id not in parent_of:
            continue
        seen: set[str] = set()
        current: str | None = category_id
        while current is not None and current in parent_of and current not in seen:
            seen.add(current)
            totals[current] += amount
            current = parent_of[current]
    return totals


def budget_state(spent_minor: int, limit_minor: int) -> BudgetState:
    """ok below 90%; near_limit from 90% up to and including the limit; over
    only when spent is greater than the limit. Integer arithmetic throughout:
    money never goes through floats."""
    if spent_minor > limit_minor:
        return "over"
    if spent_minor * 100 >= limit_minor * NEAR_LIMIT_PERCENT:
        return "near_limit"
    return "ok"


def percent_used(spent_minor: int, limit_minor: int) -> int:
    """Whole percent of the limit that is spent, rounded down. Can exceed 100."""
    return spent_minor * 100 // limit_minor
