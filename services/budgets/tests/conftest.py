"""Test fixtures.

Tests run against a real Postgres (docs/adr/0005). One fresh database is
created per test session, the repository's own SQL migrations are applied to
it, and it is dropped at the end. Tests do not share rows: each one creates
its own users with unique ids.

The server comes from BUDGETS_TEST_SERVER_URL, defaulting to the Postgres in
docker-compose.yml (`docker compose up -d db`).
"""

import json
import os
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, Engine, create_engine, text

from budgets_service.app import create_app
from budgets_service.auth import mint_token
from budgets_service.config import Settings, to_sqlalchemy_url
from budgets_service.db import build_engine
from budgets_service.email import CaptureSender, EmailMessage

REPO_ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = REPO_ROOT / "drizzle"
DEFAULT_SERVER_URL = "postgres://postgres:postgres@127.0.0.1:54329/postgres"
TEST_SECRET = "test-budgets-service-secret-0123456789abcdef"

# A fixed "now" in the middle of a month, so tests control which
# transactions fall inside the budget month.
NOW = datetime(2026, 7, 15, 12, 0, tzinfo=UTC)


def _apply_migrations(conn: Connection) -> None:
    """Apply drizzle/*.sql in journal order, as the Node app does at startup."""
    journal = json.loads((MIGRATIONS / "meta" / "_journal.json").read_text())
    for entry in journal["entries"]:
        sql = (MIGRATIONS / f"{entry['tag']}.sql").read_text()
        for statement in sql.split("--> statement-breakpoint"):
            if statement.strip():
                conn.exec_driver_sql(statement)


@pytest.fixture(scope="session")
def database_url() -> Iterator[str]:
    server_url = to_sqlalchemy_url(os.environ.get("BUDGETS_TEST_SERVER_URL", DEFAULT_SERVER_URL))
    name = f"budgets_test_{uuid.uuid4().hex[:12]}"
    admin = create_engine(server_url, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}"'))
    except Exception as exc:  # pragma: no cover - environment problem
        pytest.exit(
            "Cannot reach Postgres for the tests. Start it with "
            f"`docker compose up -d db` or set BUDGETS_TEST_SERVER_URL. ({exc})",
            returncode=2,
        )
    url = server_url.rsplit("/", 1)[0] + f"/{name}"
    setup = create_engine(url)
    with setup.begin() as conn:
        _apply_migrations(conn)
    setup.dispose()
    try:
        yield url
    finally:
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


@pytest.fixture(scope="session")
def engine(database_url: str) -> Iterator[Engine]:
    engine = build_engine(database_url)
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def settings(database_url: str) -> Settings:
    return Settings(
        _env_file=None,
        DATABASE_URL=database_url,
        BUDGETS_SERVICE_SECRET=TEST_SECRET,
        BILLING_FREE_MAX_BUDGETS=3,
        LOG_LEVEL="warning",
    )


@dataclass
class Clock:
    now: datetime = NOW

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


class Outbox(CaptureSender):
    """The test email provider, with a switch to make sends fail."""

    failing: bool = False

    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        if self.failing:
            raise RuntimeError("email provider is down")
        super().send(message, idempotency_key=idempotency_key)


@pytest.fixture
def outbox() -> Outbox:
    return Outbox()


@pytest.fixture
def client(
    settings: Settings, engine: Engine, clock: Clock, outbox: Outbox
) -> Iterator[TestClient]:
    app = create_app(settings, engine, outbox)
    app.state.clock = clock
    with TestClient(app) as test_client:
        yield test_client


def auth(user_id: str) -> dict[str, str]:
    """Authorization header for a user, minted the way the Node app does."""
    return {"Authorization": f"Bearer {mint_token(user_id, TEST_SECRET)}"}


@dataclass
class World:
    """Builds the rows a test needs, straight in the database: the things the
    Node app owns (users, accounts, categories, transactions, subscriptions)."""

    engine: Engine
    _account_of: dict[str, str] = field(default_factory=dict)

    def user(
        self, *, plan: str | None = None, status: str = "active", verified: bool = False
    ) -> str:
        """A user with no email address, or with a verified one."""
        user_id = f"u-{uuid.uuid4().hex[:12]}"
        account_id = f"acc-{uuid.uuid4().hex[:12]}"
        with self.engine.begin() as conn:
            conn.execute(
                text("INSERT INTO users (id, username, password_hash) VALUES (:id, :id, 'x')"),
                {"id": user_id},
            )
            conn.execute(
                text("INSERT INTO accounts (id, user_id, name) VALUES (:id, :user, 'Main')"),
                {"id": account_id, "user": user_id},
            )
        self._account_of[user_id] = account_id
        if plan:
            self.set_plan(user_id, plan, status)
        if verified:
            self.set_email(user_id, verified=True)
        return user_id

    @staticmethod
    def email_of(user_id: str) -> str:
        return f"{user_id}@example.test"

    def set_email(self, user_id: str, *, verified: bool) -> str:
        email = self.email_of(user_id)
        with self.engine.begin() as conn:
            conn.execute(
                text("UPDATE users SET email = :email, email_verified_at = :at WHERE id = :id"),
                {"email": email, "at": NOW if verified else None, "id": user_id},
            )
        return email

    def set_plan(self, user_id: str, plan: str, status: str = "active") -> None:
        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO subscriptions (user_id, plan, status) "
                    "VALUES (:user, :plan, :status) "
                    "ON CONFLICT (user_id) DO UPDATE SET plan = :plan, status = :status"
                ),
                {"user": user_id, "plan": plan, "status": status},
            )

    def category(self, user_id: str, name: str, parent: str | None = None) -> str:
        category_id = f"cat-{uuid.uuid4().hex[:12]}"
        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO categories (id, user_id, name, parent_id) "
                    "VALUES (:id, :user, :name, :parent)"
                ),
                {"id": category_id, "user": user_id, "name": name, "parent": parent},
            )
        return category_id

    def transaction(
        self,
        user_id: str,
        amount_minor: int,
        category: str | None,
        on: date = NOW.date(),
        source: str = "manual",
    ) -> str:
        transaction_id = f"txn-{uuid.uuid4().hex[:12]}"
        with self.engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO transactions "
                    "(id, user_id, account_id, date, amount_minor, category_id, source) "
                    "VALUES (:id, :user, :account, :date, :amount, :category, :source)"
                ),
                {
                    "id": transaction_id,
                    "user": user_id,
                    "account": self._account_of[user_id],
                    "date": on,
                    "amount": amount_minor,
                    "category": category,
                    "source": source,
                },
            )
        return transaction_id


@pytest.fixture
def world(engine: Engine) -> World:
    return World(engine)


CreateBudget = Callable[[str, str, int], str]


@pytest.fixture
def create_budget(client: TestClient) -> CreateBudget:
    """Create a budget through the API and return its id."""

    def _create(user_id: str, category_id: str, limit_minor: int) -> str:
        response = client.post(
            "/budgets",
            json={"category_id": category_id, "limit_minor": limit_minor},
            headers=auth(user_id),
        )
        assert response.status_code == 201, response.text
        return str(response.json()["id"])

    return _create
