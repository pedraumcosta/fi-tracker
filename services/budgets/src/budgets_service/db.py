"""Engine construction and the per-request transaction."""

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import Connection, Engine, create_engine


def build_engine(url: str) -> Engine:
    return create_engine(
        url,
        pool_size=5,
        max_overflow=5,
        pool_pre_ping=True,
        # No server-side prepared statements: keeps the service safe behind
        # transaction-pooling proxies (PgBouncer, managed Postgres poolers).
        connect_args={"prepare_threshold": None},
    )


def get_connection(request: Request) -> Iterator[Connection]:
    """One database transaction per request: committed when the handler
    returns, rolled back when it raises."""
    engine: Engine = request.app.state.engine
    with engine.begin() as connection:
        yield connection
