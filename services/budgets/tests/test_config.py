"""Startup configuration fails closed."""

import pytest

from budgets_service.config import DEV_SERVICE_SECRET, Settings, to_sqlalchemy_url

URL = "postgres://u:p@localhost:5432/app"
GOOD_SECRET = "a-real-secret-that-is-long-enough-0123456789"


def settings(**env: object) -> Settings:
    return Settings(_env_file=None, **env)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "url",
    [URL, "postgresql://u:p@localhost:5432/app", "postgresql+psycopg://u:p@localhost:5432/app"],
)
def test_accepts_the_url_forms_the_node_app_uses(url: str) -> None:
    assert to_sqlalchemy_url(url) == "postgresql+psycopg://u:p@localhost:5432/app"


def test_rejects_a_non_postgres_url() -> None:
    with pytest.raises(RuntimeError, match="postgres://"):
        to_sqlalchemy_url("sqlite:///data.db")


def test_needs_a_database_url() -> None:
    with pytest.raises(RuntimeError, match="DATABASE_URL must be set"):
        settings(BUDGETS_SERVICE_SECRET=GOOD_SECRET).validate_for_startup()


def test_test_mode_reads_only_the_test_database_url() -> None:
    # Tests must never reach a real database by accident.
    with pytest.raises(RuntimeError, match="TEST_DATABASE_URL must be set"):
        settings(TEST_MODE="1", DATABASE_URL=URL).resolved_database_url()

    both = settings(
        TEST_MODE="1", DATABASE_URL=URL, TEST_DATABASE_URL="postgres://u:p@localhost:5432/test"
    )
    assert both.resolved_database_url().endswith("/test")


def test_outside_test_mode_the_test_url_is_ignored() -> None:
    both = settings(DATABASE_URL=URL, TEST_DATABASE_URL="postgres://u:p@localhost:5432/test")
    assert both.resolved_database_url().endswith("/app")


def test_development_falls_back_to_the_dev_secret() -> None:
    dev = settings(DATABASE_URL=URL)
    dev.validate_for_startup()
    assert dev.service_secret == DEV_SERVICE_SECRET


def test_production_refuses_the_dev_secret() -> None:
    with pytest.raises(RuntimeError, match="dev fallback"):
        settings(NODE_ENV="production", DATABASE_URL=URL).validate_for_startup()


def test_refuses_a_short_secret() -> None:
    with pytest.raises(RuntimeError, match="at least 32"):
        settings(DATABASE_URL=URL, BUDGETS_SERVICE_SECRET="too-short").validate_for_startup()


def test_production_boots_with_a_real_secret() -> None:
    settings(
        NODE_ENV="production", DATABASE_URL=URL, BUDGETS_SERVICE_SECRET=GOOD_SECRET
    ).validate_for_startup()


def test_free_budget_cap_defaults_to_three_and_must_be_positive() -> None:
    assert settings(DATABASE_URL=URL).free_max_budgets == 3
    assert settings(DATABASE_URL=URL, BILLING_FREE_MAX_BUDGETS="5").free_max_budgets == 5
    with pytest.raises(ValueError, match="greater than or equal to 1"):
        settings(DATABASE_URL=URL, BILLING_FREE_MAX_BUDGETS="0")
