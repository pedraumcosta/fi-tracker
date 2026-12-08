"""Application factory."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI
from sqlalchemy import Engine

from budgets_service.api import router, test_router
from budgets_service.config import Settings
from budgets_service.db import build_engine
from budgets_service.email import EmailSender, build_sender
from budgets_service.errors import install_error_handlers
from budgets_service.logging import configure_logging, install_request_logging
from budgets_service.mcp_server import build_mcp_app


def create_app(
    settings: Settings,
    engine: Engine | None = None,
    email_sender: EmailSender | None = None,
) -> FastAPI:
    """Build the app. Tests pass their own settings, engine and email sender."""
    settings.validate_for_startup()
    configure_logging(settings.log_level)
    owned_engine = engine is None
    app_engine = engine or build_engine(settings.resolved_database_url())

    def now() -> datetime:
        # The same clock as the HTTP API (tests pin `app.state.clock`).
        clock = getattr(app.state, "clock", None)
        return clock() if clock else datetime.now(UTC)

    mcp = build_mcp_app(settings, app_engine, now) if settings.mcp_enabled else None

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        try:
            if mcp is None:
                yield
            else:
                async with mcp[0].session_manager.run():
                    yield
        finally:
            if owned_engine:
                app_engine.dispose()

    app = FastAPI(
        title="Budgets service",
        version="0.1.0",
        lifespan=lifespan,
        # Private service: no interactive docs in production.
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None,
        openapi_url=None if settings.is_production else "/openapi.json",
    )
    app.state.settings = settings
    app.state.engine = app_engine
    app.state.email_sender = email_sender or build_sender(settings)

    install_request_logging(app)
    install_error_handlers(app)
    app.include_router(router)
    if settings.test_mode:
        app.include_router(test_router)
    if mcp is not None:
        # After the routers: only paths they do not serve reach the MCP app,
        # which answers on /mcp and 404s everything else.
        app.mount("/", mcp[1])
    return app
