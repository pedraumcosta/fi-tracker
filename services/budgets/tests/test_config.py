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


PRODUCTION = {
    "NODE_ENV": "production",
    "DATABASE_URL": URL,
    "BUDGETS_SERVICE_SECRET": GOOD_SECRET,
    "EMAIL_PROVIDER": "resend",
    "RESEND_API_KEY": "re_test",
    "EMAIL_FROM": "Finance Tracker <alerts@example.test>",
    "APP_BASE_URL": "https://app.example.test/",
}


def test_production_boots_with_a_complete_configuration() -> None:
    production = settings(**PRODUCTION)
    production.validate_for_startup()
    assert production.email_provider() == "resend"
    assert production.app_base_url == "https://app.example.test"


@pytest.mark.parametrize(
    ("missing", "message"),
    [
        ("EMAIL_PROVIDER", "EMAIL_PROVIDER must be configured in production"),
        ("RESEND_API_KEY", "RESEND_API_KEY must be set"),
        ("EMAIL_FROM", "EMAIL_FROM must be set in production"),
        ("APP_BASE_URL", "APP_BASE_URL must be set in production"),
    ],
)
def test_production_refuses_to_boot_without_working_email(missing: str, message: str) -> None:
    # Same rule as the Node app: an alert that cannot be sent is a broken feature.
    env = {k: v for k, v in PRODUCTION.items() if k != missing}
    with pytest.raises(RuntimeError, match=message):
        settings(**env).validate_for_startup()


@pytest.mark.parametrize(
    "sender",
    [
        "Finance Tracker onboarding@resend.dev",  # a name without angle brackets
        "Finance Tracker <onboarding@resend.dev",
        "not-an-address",
        "<>",
    ],
)
def test_refuses_a_malformed_sender_when_email_is_really_sent(sender: str) -> None:
    # Resend rejects such a sender with HTTP 422 on every message, so the
    # mistake would only show when the first alert fails.
    with pytest.raises(RuntimeError, match="EMAIL_FROM must look like"):
        settings(
            DATABASE_URL=URL, EMAIL_PROVIDER="resend", RESEND_API_KEY="re_test", EMAIL_FROM=sender
        ).validate_for_startup()


@pytest.mark.parametrize("sender", ["alerts@example.test", "Finance Tracker <alerts@example.test>"])
def test_accepts_both_sender_forms(sender: str) -> None:
    resend = settings(
        DATABASE_URL=URL, EMAIL_PROVIDER="resend", RESEND_API_KEY="re_test", EMAIL_FROM=sender
    )
    resend.validate_for_startup()
    assert resend.email_from == sender


def test_the_console_provider_does_not_police_the_sender() -> None:
    settings(
        DATABASE_URL=URL, EMAIL_FROM="Finance Tracker onboarding@resend.dev"
    ).validate_for_startup()


def test_email_provider_by_environment() -> None:
    assert settings(DATABASE_URL=URL).email_provider() == "console"
    assert settings(DATABASE_URL=URL, EMAIL_PROVIDER="resend").email_provider() == "resend"
    # Test mode always captures, whatever else is configured.
    assert settings(TEST_MODE="1", EMAIL_PROVIDER="resend").email_provider() == "test"


def test_free_budget_cap_defaults_to_three_and_must_be_positive() -> None:
    assert settings(DATABASE_URL=URL).free_max_budgets == 3
    assert settings(DATABASE_URL=URL, BILLING_FREE_MAX_BUDGETS="5").free_max_budgets == 5
    with pytest.raises(ValueError, match="greater than or equal to 1"):
        settings(DATABASE_URL=URL, BILLING_FREE_MAX_BUDGETS="0")
