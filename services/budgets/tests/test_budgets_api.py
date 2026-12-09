"""Budgets through the HTTP API, against Postgres."""

from datetime import date
from typing import Any

import pytest
from fastapi.testclient import TestClient

from budgets_service import repo

from .conftest import Clock, CreateBudget, World, auth


def listing(client: TestClient, user: str) -> dict[str, Any]:
    response = client.get("/budgets", headers=auth(user))
    assert response.status_code == 200, response.text
    return dict(response.json())


def only_budget(client: TestClient, user: str) -> dict[str, Any]:
    budgets = listing(client, user)["budgets"]
    assert len(budgets) == 1
    return dict(budgets[0])


class TestCrud:
    def test_a_new_user_has_no_budgets(self, client: TestClient, world: World) -> None:
        user = world.user()
        assert listing(client, user) == {
            "month": "2026-07",
            "budgets": [],
            "usage": {"plan": "free", "count": 0, "max": 3},
        }

    def test_create_returns_the_budget_with_its_status(
        self, client: TestClient, world: World
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -12_34, groceries)

        response = client.post(
            "/budgets",
            json={"category_id": groceries, "limit_minor": 500_00},
            headers=auth(user),
        )

        assert response.status_code == 201
        body = response.json()
        assert body == {
            "id": body["id"],
            "category_id": groceries,
            "category_name": "Groceries",
            "category_color": "#6b7280",
            "limit_minor": 500_00,
            "spent_minor": 12_34,
            "left_minor": 487_66,
            "percent_used": 2,
            "state": "ok",
        }
        assert only_budget(client, user) == body

    def test_change_the_limit(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -400_00, groceries)
        budget = create_budget(user, groceries, 500_00)

        response = client.patch(
            f"/budgets/{budget}", json={"limit_minor": 300_00}, headers=auth(user)
        )

        assert response.status_code == 200
        assert response.json()["limit_minor"] == 300_00
        assert response.json()["left_minor"] == -100_00
        assert response.json()["state"] == "over"

    def test_remove(self, client: TestClient, world: World, create_budget: CreateBudget) -> None:
        user = world.user()
        budget = create_budget(user, world.category(user, "Groceries"), 500_00)

        assert client.delete(f"/budgets/{budget}", headers=auth(user)).status_code == 204
        assert listing(client, user)["budgets"] == []
        # Removing it again is "not found".
        assert client.delete(f"/budgets/{budget}", headers=auth(user)).status_code == 404

    def test_budgets_are_listed_by_category_name(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        for name in ("transport", "Groceries", "Housing"):
            create_budget(user, world.category(user, name), 100_00)
        names = [b["category_name"] for b in listing(client, user)["budgets"]]
        assert names == ["Groceries", "Housing", "transport"]

    def test_one_budget_per_category(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        create_budget(user, groceries, 500_00)

        response = client.post(
            "/budgets",
            json={"category_id": groceries, "limit_minor": 100_00},
            headers=auth(user),
        )

        assert response.status_code == 409
        assert response.json()["error"]["code"] == "budget_exists"

    def test_a_removed_budget_can_be_created_again(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        first = create_budget(user, groceries, 500_00)
        client.delete(f"/budgets/{first}", headers=auth(user))
        assert create_budget(user, groceries, 200_00) != first


class TestSpent:
    def test_includes_subcategories_at_any_depth(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        food = world.category(user, "Food")
        groceries = world.category(user, "Groceries", parent=food)
        dairy = world.category(user, "Dairy", parent=groceries)
        other = world.category(user, "Transport")
        world.transaction(user, -100_00, food)
        world.transaction(user, -20_00, groceries)
        world.transaction(user, -3_00, dairy)
        world.transaction(user, -999_00, other)
        create_budget(user, food, 1000_00)

        assert only_budget(client, user)["spent_minor"] == 123_00

    def test_parent_and_child_budgets_each_count_their_own_subtree(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        food = world.category(user, "Food")
        dairy = world.category(user, "Dairy", parent=food)
        world.transaction(user, -100_00, food)
        world.transaction(user, -30_00, dairy)
        create_budget(user, food, 1000_00)
        create_budget(user, dairy, 50_00)

        spent = {b["category_name"]: b["spent_minor"] for b in listing(client, user)["budgets"]}
        assert spent == {"Food": 130_00, "Dairy": 30_00}

    def test_income_and_refunds_do_not_reduce_spent(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -100_00, groceries)
        world.transaction(user, 40_00, groceries)  # a refund
        world.transaction(user, 5000_00, groceries)  # income filed here by mistake
        create_budget(user, groceries, 500_00)

        assert only_budget(client, user)["spent_minor"] == 100_00

    def test_uncategorized_spending_counts_toward_nothing(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -100_00, None)
        create_budget(user, groceries, 500_00)

        assert only_budget(client, user)["spent_minor"] == 0

    def test_only_the_current_budget_month_counts(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -1_00, groceries, on=date(2026, 6, 30))  # last month
        world.transaction(user, -10_00, groceries, on=date(2026, 7, 1))  # first day
        world.transaction(user, -100_00, groceries, on=date(2026, 7, 31))  # last day
        world.transaction(user, -1000_00, groceries, on=date(2026, 8, 1))  # next month
        world.transaction(user, -5000_00, groceries, on=date(2025, 7, 15))  # last year
        create_budget(user, groceries, 500_00)

        assert only_budget(client, user)["spent_minor"] == 110_00

    def test_spent_starts_from_zero_in_a_new_month(
        self, client: TestClient, world: World, create_budget: CreateBudget, clock: Clock
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        world.transaction(user, -600_00, groceries)
        create_budget(user, groceries, 500_00)
        assert only_budget(client, user)["state"] == "over"

        clock.now = clock.now.replace(month=8, day=1, hour=0, minute=0)

        august = listing(client, user)
        assert august["month"] == "2026-08"
        assert august["budgets"][0]["spent_minor"] == 0
        assert august["budgets"][0]["left_minor"] == 500_00
        assert august["budgets"][0]["state"] == "ok"

    def test_a_receipt_counts_by_its_transaction_category(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        # Receipt items carry their own categories; budgets ignore them
        # (docs/adr/0004). The receipt transaction itself is filed under
        # Groceries, so it counts there and not under Dairy.
        user = world.user()
        groceries = world.category(user, "Groceries")
        dairy = world.category(user, "Dairy", parent=groceries)
        world.transaction(user, -40_00, groceries, source="receipt")
        create_budget(user, groceries, 500_00)
        create_budget(user, dairy, 100_00)

        spent = {b["category_name"]: b["spent_minor"] for b in listing(client, user)["budgets"]}
        assert spent == {"Groceries": 40_00, "Dairy": 0}

    def test_any_category_can_be_budgeted_including_transfers(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        user = world.user()
        transfers = world.category(user, "Transfers")
        world.transaction(user, -2000_00, transfers)
        create_budget(user, transfers, 1000_00)

        assert only_budget(client, user)["state"] == "over"


class TestStatus:
    @pytest.mark.parametrize(
        ("spent", "state", "left", "percent"),
        [
            (0, "ok", 100_00, 0),
            (89_99, "ok", 10_01, 89),
            (90_00, "near_limit", 10_00, 90),
            (100_00, "near_limit", 0, 100),  # equal to the limit is not over
            (100_01, "over", -1, 100),
            (250_00, "over", -150_00, 250),
        ],
    )
    def test_states(
        self,
        client: TestClient,
        world: World,
        create_budget: CreateBudget,
        spent: int,
        state: str,
        left: int,
        percent: int,
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")
        if spent:
            world.transaction(user, -spent, groceries)
        create_budget(user, groceries, 100_00)

        budget = only_budget(client, user)
        assert (budget["state"], budget["left_minor"], budget["percent_used"]) == (
            state,
            left,
            percent,
        )


class TestValidation:
    @pytest.mark.parametrize(
        "limit",
        [0, -1, -500_00, 2_000_000_001, 12.5, "100", None, True],
        ids=["zero", "negative", "very-negative", "too-large", "float", "string", "null", "bool"],
    )
    def test_invalid_limits_are_rejected_on_create(
        self, client: TestClient, world: World, limit: object
    ) -> None:
        user = world.user()
        groceries = world.category(user, "Groceries")

        response = client.post(
            "/budgets",
            json={"category_id": groceries, "limit_minor": limit},
            headers=auth(user),
        )

        assert response.status_code == 422
        assert response.json()["error"]["code"] == "validation_error"
        assert response.json()["error"]["fields"] == ["limit_minor"]
        assert listing(client, user)["budgets"] == []

    def test_missing_fields_are_rejected(self, client: TestClient, world: World) -> None:
        user = world.user()
        response = client.post("/budgets", json={}, headers=auth(user))
        assert response.status_code == 422
        assert response.json()["error"]["fields"] == ["category_id", "limit_minor"]

    def test_unknown_fields_are_rejected(self, client: TestClient, world: World) -> None:
        # In particular a client cannot name the user it acts for.
        user = world.user()
        groceries = world.category(user, "Groceries")
        response = client.post(
            "/budgets",
            json={"category_id": groceries, "limit_minor": 100_00, "user_id": "someone-else"},
            headers=auth(user),
        )
        assert response.status_code == 422

    @pytest.mark.parametrize("limit", [0, -1, "100"])
    def test_invalid_limits_are_rejected_on_update(
        self, client: TestClient, world: World, create_budget: CreateBudget, limit: object
    ) -> None:
        user = world.user()
        budget = create_budget(user, world.category(user, "Groceries"), 500_00)

        response = client.patch(
            f"/budgets/{budget}", json={"limit_minor": limit}, headers=auth(user)
        )

        assert response.status_code == 422
        assert only_budget(client, user)["limit_minor"] == 500_00

    def test_an_unknown_category_is_not_found(self, client: TestClient, world: World) -> None:
        user = world.user()
        response = client.post(
            "/budgets",
            json={"category_id": "no-such-category", "limit_minor": 100_00},
            headers=auth(user),
        )
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "category_not_found"


class TestTenancy:
    """Another user's data is indistinguishable from data that does not exist."""

    def test_users_only_see_their_own_budgets(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        alice, bob = world.user(), world.user()
        create_budget(alice, world.category(alice, "Groceries"), 500_00)

        assert listing(client, bob)["budgets"] == []
        assert listing(client, bob)["usage"]["count"] == 0

    def test_cannot_change_or_remove_another_users_budget(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        alice, bob = world.user(), world.user()
        budget = create_budget(alice, world.category(alice, "Groceries"), 500_00)

        patched = client.patch(f"/budgets/{budget}", json={"limit_minor": 1}, headers=auth(bob))
        deleted = client.delete(f"/budgets/{budget}", headers=auth(bob))

        for response in (patched, deleted):
            assert response.status_code == 404
            assert response.json()["error"]["code"] == "budget_not_found"
        assert only_budget(client, alice)["limit_minor"] == 500_00

    def test_cannot_budget_another_users_category(self, client: TestClient, world: World) -> None:
        alice, bob = world.user(), world.user()
        alices = world.category(alice, "Groceries")

        response = client.post(
            "/budgets", json={"category_id": alices, "limit_minor": 100_00}, headers=auth(bob)
        )

        # Same answer as for a category that does not exist at all.
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "category_not_found"

    def test_another_users_spending_is_never_counted(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        alice, bob = world.user(), world.user()
        alices = world.category(alice, "Groceries")
        bobs = world.category(bob, "Groceries")
        world.transaction(bob, -900_00, bobs)
        create_budget(alice, alices, 500_00)

        assert only_budget(client, alice)["spent_minor"] == 0

    def test_a_category_under_another_users_parent_does_not_roll_up_across_users(
        self, client: TestClient, world: World, create_budget: CreateBudget
    ) -> None:
        # Bad data of a kind the app no longer allows, but must still be safe.
        alice, bob = world.user(), world.user()
        alices = world.category(alice, "Food")
        bobs_child = world.category(bob, "Snacks", parent=alices)
        world.transaction(bob, -50_00, bobs_child)
        create_budget(alice, alices, 500_00)

        assert only_budget(client, alice)["spent_minor"] == 0


def test_a_category_deleted_during_creation_is_reported_as_not_found(
    client: TestClient, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The Node app can delete the category between the check and the insert.
    # The insert then fails on the foreign key, which is not "budget exists".
    user = world.user()
    monkeypatch.setattr(repo, "category_exists", lambda *_: True)

    response = client.post(
        "/budgets",
        json={"category_id": "a-category-that-was-just-deleted", "limit_minor": 100_00},
        headers=auth(user),
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "category_not_found"
