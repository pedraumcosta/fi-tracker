"""Pure rules: no database."""

from datetime import UTC, date, datetime, timedelta, timezone

import pytest

from budgets_service.domain import budget_month, budget_state, percent_used, roll_up_spend


class TestBudgetMonth:
    def test_is_the_utc_calendar_month_as_a_half_open_range(self) -> None:
        month = budget_month(datetime(2026, 7, 15, 12, 0, tzinfo=UTC))
        assert (month.label, month.start, month.end) == (
            "2026-07",
            date(2026, 7, 1),
            date(2026, 8, 1),
        )

    def test_december_rolls_into_the_next_year(self) -> None:
        month = budget_month(datetime(2026, 12, 31, 23, 59, tzinfo=UTC))
        assert (month.label, month.end) == ("2026-12", date(2027, 1, 1))

    def test_first_and_last_instant_of_a_month(self) -> None:
        assert budget_month(datetime(2026, 7, 1, 0, 0, tzinfo=UTC)).label == "2026-07"
        assert budget_month(datetime(2026, 7, 31, 23, 59, 59, tzinfo=UTC)).label == "2026-07"

    def test_reads_the_instant_in_utc_whatever_its_offset(self) -> None:
        # 22:00 on 31 July in UTC-3 is already 01:00 on 1 August in UTC.
        local = datetime(2026, 7, 31, 22, 0, tzinfo=timezone(timedelta(hours=-3)))
        assert budget_month(local).label == "2026-08"

    def test_rejects_a_naive_datetime(self) -> None:
        with pytest.raises(ValueError, match="timezone-aware"):
            budget_month(datetime(2026, 7, 15))


class TestRollUpSpend:
    def test_adds_every_descendant_at_any_depth(self) -> None:
        parent_of = {"food": None, "groceries": "food", "dairy": "groceries", "rent": None}
        spent = roll_up_spend(parent_of, {"food": 100, "groceries": 20, "dairy": 3, "rent": 900})
        assert spent == {"food": 123, "groceries": 23, "dairy": 3, "rent": 900}

    def test_categories_without_spending_are_zero(self) -> None:
        assert roll_up_spend({"a": None, "b": "a"}, {}) == {"a": 0, "b": 0}

    def test_ignores_spending_in_unknown_categories(self) -> None:
        assert roll_up_spend({"a": None}, {"someone-elses": 50}) == {"a": 0}

    def test_a_parent_that_is_not_the_users_ends_the_walk(self) -> None:
        assert roll_up_spend({"a": "not-mine"}, {"a": 10}) == {"a": 10}

    def test_a_parent_cycle_neither_loops_nor_double_counts(self) -> None:
        spent = roll_up_spend({"a": "b", "b": "a"}, {"a": 10, "b": 1})
        assert spent == {"a": 11, "b": 11}

    def test_a_category_that_is_its_own_parent(self) -> None:
        assert roll_up_spend({"a": "a"}, {"a": 10}) == {"a": 10}


class TestBudgetState:
    @pytest.mark.parametrize(
        ("spent", "limit", "expected"),
        [
            (0, 10000, "ok"),
            (8999, 10000, "ok"),
            (9000, 10000, "near_limit"),  # exactly 90%
            (10000, 10000, "near_limit"),  # equal to the limit is not over
            (10001, 10000, "over"),
            (1, 1, "near_limit"),
            (2, 1, "over"),
            # 90% of 3 is 2.7: integer arithmetic must not round 2 up to it.
            (2, 3, "ok"),
            (3, 3, "near_limit"),
        ],
    )
    def test_boundaries(self, spent: int, limit: int, expected: str) -> None:
        assert budget_state(spent, limit) == expected

    def test_percent_used_rounds_down_and_can_exceed_100(self) -> None:
        assert percent_used(0, 300) == 0
        assert percent_used(299, 300) == 99
        assert percent_used(300, 300) == 100
        assert percent_used(451, 300) == 150
