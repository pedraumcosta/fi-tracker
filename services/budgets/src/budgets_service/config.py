"""Environment-backed settings, validated once at startup.

Mirrors the Node app's `src/server/env.ts`: the same variable names where the
two processes share a setting, and the same fail-closed stance in production.
"""

import re
from functools import lru_cache
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Well-known development fallback, like the Node app's DEV_SESSION_SECRET.
# Refused in production.
DEV_SERVICE_SECRET = "dev-budgets-service-secret-change-in-production"  # noqa: S105

MIN_SECRET_LENGTH = 32

EmailProvider = Literal["console", "test", "resend"]

DEFAULT_EMAIL_FROM = "Finance Tracker <no-reply@localhost>"

# A sender the email provider accepts: a bare address, or a display name
# followed by the address in angle brackets. Checked at startup when email is
# really sent (the same rule is in the Node app's src/server/env.ts).
EMAIL_FROM_PATTERN = re.compile(r"(?:[^\s<>@]+@[^\s<>@]+|[^<>]+<[^\s<>@]+@[^\s<>@]+>)")
DEFAULT_APP_BASE_URL = "http://localhost:3000"


class Settings(BaseSettings):
    # The service is started from the repository root, so these are the same
    # files the Node app reads. Later files win, matching the Node app's
    # precedence (.env.local over .env).
    model_config = SettingsConfigDict(
        env_file=(".env", ".env.local"),
        extra="ignore",
        populate_by_name=True,
    )

    node_env: str | None = Field(default=None, validation_alias="NODE_ENV")
    test_mode: bool = Field(default=False, validation_alias="TEST_MODE")

    database_url: str | None = Field(default=None, validation_alias="DATABASE_URL")
    test_database_url: str | None = Field(default=None, validation_alias="TEST_DATABASE_URL")

    # Shared with the Node app, which signs the short-lived tokens this
    # service verifies.
    service_secret: str = Field(
        default=DEV_SERVICE_SECRET, validation_alias="BUDGETS_SERVICE_SECRET"
    )

    # Budgets a free-plan user may have; Pro is unlimited.
    free_max_budgets: int = Field(
        default=3,
        ge=1,
        validation_alias=AliasChoices("BILLING_FREE_MAX_BUDGETS"),
    )

    # Transactional email: the same variables and rules as the Node app's
    # src/server/env.ts, so one configuration serves both processes.
    email_provider_name: str | None = Field(default=None, validation_alias="EMAIL_PROVIDER")
    resend_api_key: str | None = Field(default=None, validation_alias="RESEND_API_KEY")
    email_from_address: str | None = Field(default=None, validation_alias="EMAIL_FROM")
    app_base_url_raw: str | None = Field(default=None, validation_alias="APP_BASE_URL")

    log_level: str = Field(default="info", validation_alias="LOG_LEVEL")

    @property
    def is_production(self) -> bool:
        return self.node_env == "production"

    @property
    def mcp_enabled(self) -> bool:
        """The read-only MCP endpoint. Its tokens are demo-grade
        (`auth.mint_mcp_token`), so it is never mounted in production."""
        return not self.is_production

    @property
    def email_from(self) -> str:
        return self.email_from_address or DEFAULT_EMAIL_FROM

    @property
    def app_base_url(self) -> str:
        return (self.app_base_url_raw or DEFAULT_APP_BASE_URL).rstrip("/")

    def email_provider(self) -> EmailProvider:
        """Test mode captures email in memory, development prints it, and
        production must name a real provider."""
        if self.test_mode:
            return "test"
        if self.email_provider_name == "resend":
            return "resend"
        if self.is_production:
            raise RuntimeError(
                "EMAIL_PROVIDER must be configured in production (supported: resend). "
                "Refusing to boot."
            )
        return "console"

    def resolved_database_url(self) -> str:
        """The Postgres URL to use, as a SQLAlchemy URL for the psycopg driver.

        Test mode reads only TEST_DATABASE_URL and never DATABASE_URL, the
        same rule as the Node app: tests cannot reach a real database by
        accident.
        """
        url = self.test_database_url if self.test_mode else self.database_url
        if not url:
            name = "TEST_DATABASE_URL" if self.test_mode else "DATABASE_URL"
            raise RuntimeError(
                f"{name} must be set: the budgets service needs a Postgres database "
                "(start one with `docker compose up -d db`)."
            )
        return to_sqlalchemy_url(url)

    def validate_for_startup(self) -> None:
        """Refuse to boot with an unsafe configuration."""
        if len(self.service_secret) < MIN_SECRET_LENGTH:
            raise RuntimeError(
                f"BUDGETS_SERVICE_SECRET must be at least {MIN_SECRET_LENGTH} characters."
            )
        uses_dev_secret = self.service_secret == DEV_SERVICE_SECRET
        if self.is_production and not self.test_mode and uses_dev_secret:
            raise RuntimeError(
                "BUDGETS_SERVICE_SECRET must not be the dev fallback in production. "
                "Refusing to boot."
            )
        if self.email_provider() == "resend" and not self.resend_api_key:
            raise RuntimeError("RESEND_API_KEY must be set when EMAIL_PROVIDER=resend.")
        if (
            self.email_provider() == "resend"
            and self.email_from_address is not None
            and not EMAIL_FROM_PATTERN.fullmatch(self.email_from_address.strip())
        ):
            raise RuntimeError(
                "EMAIL_FROM must look like `alerts@example.com` or "
                "`Finance Tracker <alerts@example.com>`. Refusing to boot: the email "
                "provider would reject every alert."
            )
        if self.is_production and not self.test_mode:
            if not self.email_from_address:
                raise RuntimeError("EMAIL_FROM must be set in production. Refusing to boot.")
            if not self.app_base_url_raw:
                raise RuntimeError("APP_BASE_URL must be set in production. Refusing to boot.")
        self.resolved_database_url()


def to_sqlalchemy_url(url: str) -> str:
    """Accept the `postgres://` / `postgresql://` form the Node app uses."""
    for prefix in ("postgresql+psycopg://", "postgresql://", "postgres://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix) :]
    raise RuntimeError(f"Database URL must be a postgres:// connection string, got: {url[:12]}…")


@lru_cache
def get_settings() -> Settings:
    return Settings()
