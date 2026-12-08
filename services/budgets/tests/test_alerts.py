"""Over-budget alerts: one email per budget per month (docs/adr/0002)."""

import threading
from datetime import UTC, date, datetime

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from budgets_service.alerts import evaluate_user, format_amount
from budgets_service.app import create_app
from budgets_service.config import Settings
from budgets_service.email import CaptureSender, EmailMessage

from .conftest import NOW, TEST_SECRET, Clock, CreateBudget, Outbox, World, auth

NEXT_MONTH = datetime(2026, 8, 3, 9, 0, tzinfo=UTC)
LAST_MONTH = date(2026, 6, 20)


def evaluate(client: TestClient, user: str) -> dict[str, int]:
    """What the Node app calls after a write that can move spending."""
    response = client.post("/internal/alerts/evaluate", headers=auth(user))
    assert response.status_code == 200, response.text
    return dict(response.json())


def ledger(engine: Engine, user: str) -> list[tuple[str, str, int, int]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT category_id, month, spent_minor, limit_minor FROM budget_alerts "
                "WHERE user_id = :user ORDER BY month, category_id"
            ),
            {"user": user},
        )
        return [(r.category_id, r.month, r.spent_minor, r.limit_minor) for r in rows]


def sent_to(outbox: CaptureSender, user: str) -> list[EmailMessage]:
    return outbox.messages(World.email_of(user))


def test_going_over_sends_one_email_with_the_details(
    client: TestClient,
    world: World,
    create_budget: CreateBudget,
    outbox: Outbox,
    engine: Engine,
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)

    world.transaction(user, -60_00, food)
    assert evaluate(client, user) == {"over": 0, "sent": 0, "failed": 0}
    assert sent_to(outbox, user) == []

    world.transaction(user, -55_50, food)
    assert evaluate(client, user) == {"over": 1, "sent": 1, "failed": 0}

    (message,) = sent_to(outbox, user)
    assert message.subject == "You are over your Food budget"
    assert "Month: 2026-07" in message.text
    assert "Limit: 100.00" in message.text
    assert "Spent: 115.50" in message.text
    assert "Over by: 15.50" in message.text
    assert "http://localhost:3000/budgets" in message.text
    # The ledger row records what was spent and the limit at that moment.
    assert ledger(engine, user) == [(food, "2026-07", 115_50, 100_00)]


def test_exactly_at_the_limit_is_not_over(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -100_00, food)

    assert evaluate(client, user)["sent"] == 0
    assert sent_to(outbox, user) == []


def test_at_most_one_email_per_budget_per_month_and_again_next_month(
    client: TestClient,
    world: World,
    create_budget: CreateBudget,
    outbox: Outbox,
    clock: Clock,
    engine: Engine,
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -150_00, food)

    assert evaluate(client, user)["sent"] == 1
    world.transaction(user, -20_00, food)
    assert evaluate(client, user) == {"over": 1, "sent": 0, "failed": 0}
    assert evaluate(client, user)["sent"] == 0
    assert len(sent_to(outbox, user)) == 1

    # A new month starts from zero: nothing until the limit is passed again.
    clock.now = NEXT_MONTH
    assert evaluate(client, user) == {"over": 0, "sent": 0, "failed": 0}
    world.transaction(user, -101_00, food, on=NEXT_MONTH.date())
    assert evaluate(client, user)["sent"] == 1

    assert len(sent_to(outbox, user)) == 2
    assert ledger(engine, user) == [
        (food, "2026-07", 150_00, 100_00),
        (food, "2026-08", 101_00, 100_00),
    ]


def test_reading_budgets_never_sends(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox, engine: Engine
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -150_00, food)

    body = client.get("/budgets", headers=auth(user)).json()

    assert body["budgets"][0]["state"] == "over"
    assert sent_to(outbox, user) == []
    assert ledger(engine, user) == []


def test_creating_a_budget_that_is_already_over_sends(
    world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    world.transaction(user, -150_00, food)

    create_budget(user, food, 100_00)

    assert len(sent_to(outbox, user)) == 1


def test_lowering_the_limit_below_spent_sends(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    budget = create_budget(user, food, 200_00)
    world.transaction(user, -150_00, food)
    assert evaluate(client, user)["sent"] == 0

    response = client.patch(f"/budgets/{budget}", json={"limit_minor": 100_00}, headers=auth(user))

    assert response.status_code == 200
    assert response.json()["state"] == "over"
    (message,) = sent_to(outbox, user)
    assert "Limit: 100.00" in message.text


def test_raising_the_limit_and_exceeding_it_again_sends_none(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    budget = create_budget(user, food, 100_00)
    world.transaction(user, -150_00, food)
    assert evaluate(client, user)["sent"] == 1

    client.patch(f"/budgets/{budget}", json={"limit_minor": 200_00}, headers=auth(user))
    world.transaction(user, -80_00, food)

    assert evaluate(client, user) == {"over": 1, "sent": 0, "failed": 0}
    assert len(sent_to(outbox, user)) == 1


def test_delete_and_recreate_in_the_same_month_sends_none(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    world.transaction(user, -150_00, food)
    budget = create_budget(user, food, 100_00)
    assert len(sent_to(outbox, user)) == 1

    assert client.delete(f"/budgets/{budget}", headers=auth(user)).status_code == 204
    create_budget(user, food, 50_00)

    assert evaluate(client, user)["sent"] == 0
    assert len(sent_to(outbox, user)) == 1


def test_a_failed_send_leaves_no_ledger_row_and_the_next_evaluation_sends(
    client: TestClient, world: World, outbox: Outbox, engine: Engine
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    world.transaction(user, -150_00, food)

    # The budget change itself still succeeds when the email provider is down.
    outbox.failing = True
    response = client.post(
        "/budgets", json={"category_id": food, "limit_minor": 100_00}, headers=auth(user)
    )
    assert response.status_code == 201
    assert evaluate(client, user) == {"over": 1, "sent": 0, "failed": 1}
    assert ledger(engine, user) == []

    outbox.failing = False
    assert evaluate(client, user) == {"over": 1, "sent": 1, "failed": 0}
    assert len(sent_to(outbox, user)) == 1
    assert len(ledger(engine, user)) == 1


def test_no_email_without_a_verified_address_then_sent_after_verification(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox, engine: Engine
) -> None:
    user = world.user()  # no address at all
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -150_00, food)
    assert evaluate(client, user) == {"over": 0, "sent": 0, "failed": 0}

    world.set_email(user, verified=False)
    assert evaluate(client, user)["sent"] == 0
    assert outbox.messages() == []
    # No ledger row either, so the alert is still owed.
    assert ledger(engine, user) == []

    world.set_email(user, verified=True)
    assert evaluate(client, user)["sent"] == 1
    assert len(sent_to(outbox, user)) == 1


def test_a_downgraded_users_budgets_above_the_cap_still_alert(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(plan="pro", verified=True)
    categories = [world.category(user, f"Category {i}") for i in range(5)]
    for category in categories:
        create_budget(user, category, 100_00)

    world.set_plan(user, "pro", "canceled")
    world.transaction(user, -150_00, categories[4])

    assert evaluate(client, user)["sent"] == 1
    (message,) = sent_to(outbox, user)
    assert "Category 4" in message.subject


def test_a_back_dated_transaction_sends_none(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -500_00, food, on=LAST_MONTH)

    assert evaluate(client, user) == {"over": 0, "sent": 0, "failed": 0}
    assert sent_to(outbox, user) == []


def test_parent_and_child_budgets_each_send_their_own(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    groceries = world.category(user, "Groceries", parent=food)
    create_budget(user, food, 100_00)
    create_budget(user, groceries, 50_00)

    # 60 in the subcategory: over the child's 50, inside the parent's 100.
    world.transaction(user, -60_00, groceries)
    assert evaluate(client, user)["sent"] == 1
    # 50 more: the parent's rolled-up spent is now 110.
    world.transaction(user, -50_00, groceries)
    assert evaluate(client, user) == {"over": 2, "sent": 1, "failed": 0}

    subjects = sorted(m.subject for m in sent_to(outbox, user))
    assert subjects == ["You are over your Food budget", "You are over your Groceries budget"]


def test_income_and_refunds_never_bring_an_alert_closer_or_further(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    create_budget(user, food, 100_00)
    world.transaction(user, -150_00, food)
    world.transaction(user, 150_00, food)  # a full refund does not undo the spending

    assert evaluate(client, user)["sent"] == 1
    assert "Spent: 150.00" in sent_to(outbox, user)[0].text


def test_one_users_evaluation_never_alerts_another(
    client: TestClient, world: World, create_budget: CreateBudget, outbox: Outbox, engine: Engine
) -> None:
    ana = world.user(verified=True)
    bo = world.user(verified=True)
    bo_food = world.category(bo, "Food")
    create_budget(bo, bo_food, 100_00)
    world.transaction(bo, -150_00, bo_food)

    assert evaluate(client, ana) == {"over": 0, "sent": 0, "failed": 0}
    assert outbox.messages() == []
    assert ledger(engine, bo) == []


def test_evaluate_requires_a_token(client: TestClient) -> None:
    assert client.post("/internal/alerts/evaluate").status_code == 401


class GatedSender(CaptureSender):
    """Holds the first send until released, optionally failing it, so a test
    can keep one evaluation inside its transaction while another runs."""

    def __init__(self, *, fail_first: bool = False) -> None:
        super().__init__()
        self.fail_first = fail_first
        self.entered = threading.Event()
        self.release = threading.Event()
        self._calls = 0
        self._calls_lock = threading.Lock()

    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        with self._calls_lock:
            self._calls += 1
            first = self._calls == 1
        if first:
            self.entered.set()
            assert self.release.wait(timeout=10)
            if self.fail_first:
                raise RuntimeError("email provider is down")
        super().send(message, idempotency_key=idempotency_key)


def over_budget_user(world: World, engine: Engine) -> str:
    user = world.user(verified=True)
    food = world.category(user, "Food")
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO budgets (id, user_id, category_id, limit_minor) "
                "VALUES (:id, :user, :category, 10000)"
            ),
            {"id": f"b-{user}", "user": user, "category": food},
        )
    world.transaction(user, -150_00, food)
    return user


def run_two_evaluations(engine: Engine, user: str, sender: GatedSender) -> None:
    """Start one evaluation, wait until it is inside its send (ledger row
    inserted, transaction open), start a second, then let the first finish."""

    def run() -> None:
        evaluate_user(engine, user, now=NOW, sender=sender, app_base_url="http://localhost:3000")

    first = threading.Thread(target=run)
    second = threading.Thread(target=run)
    first.start()
    assert sender.entered.wait(timeout=10)
    second.start()
    # Give the second evaluation time to reach the ledger insert and wait on
    # the unique key. The outcome is the same if it has not got there yet.
    second.join(timeout=0.3)
    sender.release.set()
    first.join(timeout=10)
    second.join(timeout=10)
    assert not first.is_alive()
    assert not second.is_alive()


def test_two_concurrent_evaluations_send_one_email(world: World, engine: Engine) -> None:
    user = over_budget_user(world, engine)
    sender = GatedSender()

    run_two_evaluations(engine, user, sender)

    assert len(sender.messages()) == 1
    assert len(ledger(engine, user)) == 1


def test_a_concurrent_evaluation_takes_over_when_the_first_send_fails(
    world: World, engine: Engine
) -> None:
    user = over_budget_user(world, engine)
    sender = GatedSender(fail_first=True)

    run_two_evaluations(engine, user, sender)

    # The first rolled back and released the ledger key; the second sent.
    assert len(sender.messages()) == 1
    assert len(ledger(engine, user)) == 1


def test_format_amount() -> None:
    assert format_amount(0) == "0.00"
    assert format_amount(5) == "0.05"
    assert format_amount(123_45) == "123.45"
    assert format_amount(-5) == "-0.05"


def test_captured_emails_endpoint_exists_only_in_test_mode(
    client: TestClient, engine: Engine, database_url: str, world: World
) -> None:
    assert client.get("/test/emails").status_code == 404

    test_mode = Settings(
        _env_file=None,
        TEST_MODE="1",
        TEST_DATABASE_URL=database_url,
        BUDGETS_SERVICE_SECRET=TEST_SECRET,
        LOG_LEVEL="warning",
    )
    app = create_app(test_mode, engine)
    app.state.clock = Clock()
    with TestClient(app) as test_client:
        user = world.user(verified=True)
        food = world.category(user, "Food")
        world.transaction(user, -150_00, food)
        test_client.post(
            "/budgets", json={"category_id": food, "limit_minor": 100_00}, headers=auth(user)
        )

        mine = test_client.get("/test/emails", params={"to": World.email_of(user)}).json()
        other = test_client.get("/test/emails", params={"to": "nobody@example.test"}).json()

    assert [e["subject"] for e in mine["emails"]] == ["You are over your Food budget"]
    assert other == {"emails": []}
