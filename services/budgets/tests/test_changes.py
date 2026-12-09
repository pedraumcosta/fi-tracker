"""A budget change is: write and commit, check alerts, read the status. This
order, and what a failure in each step means, is tested at the module that
owns it, without HTTP."""

import pytest
from sqlalchemy import Engine, text

from budgets_service import alerts, changes, errors
from budgets_service.changes import ChangeContext

from .conftest import NOW, Outbox, World


@pytest.fixture
def ctx(engine: Engine, outbox: Outbox) -> ChangeContext:
    return ChangeContext(
        engine=engine,
        sender=outbox,
        now=NOW,
        free_max_budgets=3,
        app_base_url="http://app.test",
    )


def budget_count(engine: Engine, user_id: str) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(
                text("SELECT count(*) FROM budgets WHERE user_id = :user"), {"user": user_id}
            ).scalar_one()
        )


def test_creating_a_budget_that_is_already_over_emails_and_answers_over(
    ctx: ChangeContext, world: World, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    groceries = world.category(user, "Groceries")
    world.transaction(user, -15_000, groceries)

    budget = changes.create_budget(ctx, user, category_id=groceries, limit_minor=10_000)

    assert (budget.state, budget.spent_minor, budget.left_minor) == ("over", 15_000, -5_000)
    assert len(outbox.messages(world.email_of(user))) == 1


def test_lowering_a_limit_below_spent_emails_and_answers_over(
    ctx: ChangeContext, world: World, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    groceries = world.category(user, "Groceries")
    world.transaction(user, -8_000, groceries)
    budget = changes.create_budget(ctx, user, category_id=groceries, limit_minor=10_000)
    assert outbox.messages(world.email_of(user)) == []

    changed = changes.change_limit(ctx, user, budget.id, limit_minor=5_000)

    assert (changed.limit_minor, changed.state) == (5_000, "over")
    assert len(outbox.messages(world.email_of(user))) == 1


def test_the_alert_check_sees_the_committed_budget(
    ctx: ChangeContext, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The write is committed before the check starts: a second connection,
    opened by the check, can read the new budget."""
    user = world.user()
    groceries = world.category(user, "Groceries")
    seen: list[int] = []

    def spy(engine: Engine, user_id: str, **_: object) -> alerts.Evaluation:
        seen.append(budget_count(engine, user_id))
        return alerts.Evaluation(0, 0, 0)

    monkeypatch.setattr(alerts, "evaluate_user", spy)

    changes.create_budget(ctx, user, category_id=groceries, limit_minor=10_000)

    assert seen == [1]


def test_a_failing_alert_check_does_not_fail_or_undo_the_change(
    ctx: ChangeContext, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = world.user(verified=True)
    groceries = world.category(user, "Groceries")

    def broken(*_: object, **__: object) -> alerts.Evaluation:
        raise RuntimeError("alert check is broken")

    monkeypatch.setattr(alerts, "evaluate_user", broken)

    budget = changes.create_budget(ctx, user, category_id=groceries, limit_minor=10_000)

    assert budget.limit_minor == 10_000
    assert budget_count(ctx.engine, user) == 1


def test_a_refused_write_runs_no_alert_check_and_writes_nothing(
    ctx: ChangeContext, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = world.user()
    calls: list[str] = []

    def spy(*_: object, **__: object) -> alerts.Evaluation:
        calls.append("evaluated")
        return alerts.Evaluation(0, 0, 0)

    monkeypatch.setattr(alerts, "evaluate_user", spy)

    with pytest.raises(errors.ApiError) as refused:
        changes.create_budget(ctx, user, category_id="no-such-category", limit_minor=10_000)
    assert refused.value.code == "category_not_found"

    with pytest.raises(errors.ApiError) as missing:
        changes.change_limit(ctx, user, "no-such-budget", limit_minor=10_000)
    assert missing.value.code == "budget_not_found"

    assert calls == []
    assert budget_count(ctx.engine, user) == 0


def test_the_cap_refuses_the_change_before_anything_else_happens(
    ctx: ChangeContext, world: World, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    for name in ("A", "B", "C"):
        changes.create_budget(ctx, user, category_id=world.category(user, name), limit_minor=100)
    fourth = world.category(user, "D")
    world.transaction(user, -500, fourth)

    with pytest.raises(errors.ApiError) as refused:
        changes.create_budget(ctx, user, category_id=fourth, limit_minor=100)

    assert refused.value.code == "budget_limit_reached"
    assert budget_count(ctx.engine, user) == 3
    assert outbox.messages(world.email_of(user)) == []
