"""Budget cap: three on Free, unlimited on Pro; only creation is blocked."""

import threading

import pytest
from fastapi.testclient import TestClient

from .conftest import CreateBudget, World, auth


def add_budgets(world: World, create_budget: CreateBudget, user: str, count: int) -> list[str]:
    return [
        create_budget(user, world.category(user, f"Category {i}"), 100_00) for i in range(count)
    ]


def try_create(client: TestClient, world: World, user: str) -> tuple[int, dict[str, object]]:
    response = client.post(
        "/budgets",
        json={"category_id": world.category(user, "One more"), "limit_minor": 100_00},
        headers=auth(user),
    )
    return response.status_code, response.json()


def usage(client: TestClient, user: str) -> dict[str, object]:
    return dict(client.get("/budgets", headers=auth(user)).json()["usage"])


def test_free_plan_allows_three_budgets_and_blocks_the_fourth(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    add_budgets(world, create_budget, user, 3)

    status, body = try_create(client, world, user)

    assert status == 403
    assert body == {
        "error": {
            "code": "budget_limit_reached",
            "message": "The free plan is limited to 3 budgets. "
            "Upgrade to Pro for unlimited budgets.",
            "limit": 3,
        }
    }
    assert usage(client, user) == {"plan": "free", "count": 3, "max": 3}


def test_pro_is_unlimited(client: TestClient, world: World, create_budget: CreateBudget) -> None:
    user = world.user(plan="pro")
    add_budgets(world, create_budget, user, 6)
    assert usage(client, user) == {"plan": "pro", "count": 6, "max": None}


@pytest.mark.parametrize(
    ("plan", "status", "entitled"),
    [
        ("pro", "active", True),
        ("pro", "trialing", True),
        ("pro", "past_due", True),  # grace period keeps Pro
        ("pro", "canceled", False),
        ("pro", "unpaid", False),
        ("free", "active", False),
    ],
)
def test_pro_entitlement_follows_the_subscription_status(
    client: TestClient,
    world: World,
    create_budget: CreateBudget,
    plan: str,
    status: str,
    entitled: bool,
) -> None:
    user = world.user(plan=plan, status=status)
    add_budgets(world, create_budget, user, 3)

    code, _ = try_create(client, world, user)

    assert code == (201 if entitled else 403)


def test_removing_a_budget_frees_a_slot(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    budgets = add_budgets(world, create_budget, user, 3)
    client.delete(f"/budgets/{budgets[0]}", headers=auth(user))

    assert try_create(client, world, user)[0] == 201


def test_upgrading_lifts_the_cap(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    add_budgets(world, create_budget, user, 3)
    assert try_create(client, world, user)[0] == 403

    world.set_plan(user, "pro")

    assert try_create(client, world, user)[0] == 201


def test_downgrade_keeps_every_budget_working_and_only_blocks_creating(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    """A Pro user with five budgets moves to Free (docs/adr/0004)."""
    user = world.user(plan="pro")
    budgets = add_budgets(world, create_budget, user, 5)
    spending_category = client.get("/budgets", headers=auth(user)).json()["budgets"][0]
    world.transaction(user, -150_00, spending_category["category_id"])

    world.set_plan(user, "free", status="canceled")

    # All five are still listed, with their status.
    listed = client.get("/budgets", headers=auth(user)).json()
    assert len(listed["budgets"]) == 5
    assert listed["usage"] == {"plan": "free", "count": 5, "max": 3}
    assert listed["budgets"][0]["state"] == "over"

    # A limit can still be changed.
    changed = client.patch(
        f"/budgets/{budgets[0]}", json={"limit_minor": 999_00}, headers=auth(user)
    )
    assert changed.status_code == 200

    # Creating is rejected at five, four and three; allowed at two.
    assert try_create(client, world, user)[0] == 403
    for remaining, budget in zip((4, 3, 2), budgets[2:], strict=True):
        assert client.delete(f"/budgets/{budget}", headers=auth(user)).status_code == 204
        expected = 201 if remaining == 2 else 403
        assert try_create(client, world, user)[0] == expected, f"at {remaining} budgets"


def test_parallel_creates_at_the_cap_produce_exactly_one_budget(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    """The cap check and the insert are atomic: with two budgets and a cap of
    three, several simultaneous requests may add one budget between them."""
    user = world.user()
    add_budgets(world, create_budget, user, 2)
    categories = [world.category(user, f"Race {i}") for i in range(6)]
    start = threading.Barrier(len(categories))
    statuses: list[int] = []

    def create(category_id: str) -> None:
        start.wait()
        response = client.post(
            "/budgets",
            json={"category_id": category_id, "limit_minor": 100_00},
            headers=auth(user),
        )
        statuses.append(response.status_code)

    threads = [threading.Thread(target=create, args=(c,)) for c in categories]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(statuses) == [201, 403, 403, 403, 403, 403]
    assert usage(client, user)["count"] == 3


def test_parallel_creates_for_one_category_produce_exactly_one_budget(
    client: TestClient, world: World
) -> None:
    user = world.user(plan="pro")
    category = world.category(user, "Groceries")
    start = threading.Barrier(5)
    statuses: list[int] = []

    def create() -> None:
        start.wait()
        response = client.post(
            "/budgets",
            json={"category_id": category, "limit_minor": 100_00},
            headers=auth(user),
        )
        statuses.append(response.status_code)

    threads = [threading.Thread(target=create) for _ in range(5)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(statuses) == [201, 409, 409, 409, 409]
