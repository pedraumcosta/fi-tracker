"""Environment-backed settings, validated once at startup.

Mirrors the Node app's `src/server/env.ts`: the same variable names where the
two processes share a setting, and the same fail-closed stance in production.
"""

from functools import lru_cache

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Well-known development fallback, like the Node app's DEV_SESSION_SECRET.
# Refused in production.
DEV_SERVICE_SECRET = "dev-budgets-service-secret-change-in-production"  # noqa: S105

MIN_SECRET_LENGTH = 32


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

    log_level: str = Field(default="info", validation_alias="LOG_LEVEL")

    @property
    def is_production(self) -> bool:
        return self.node_env == "production"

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
