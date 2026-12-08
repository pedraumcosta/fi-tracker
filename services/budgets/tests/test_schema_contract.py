"""The schema is owned by the Node app's migrations. These tests fail when
the table definitions in `budgets_service.tables` drift from what the
migrations actually create."""

from typing import Any

from sqlalchemy import Date, DateTime, Engine, Integer, Table, Text, text
from sqlalchemy.types import TypeEngine

from budgets_service.tables import OWNED_TABLES, metadata

# Postgres data_type -> the SQLAlchemy type this service may declare for it.
# USER-DEFINED covers enums, which the service reads as text.
COMPATIBLE: dict[str, type[TypeEngine[Any]]] = {
    "text": Text,
    "integer": Integer,
    "date": Date,
    "timestamp with time zone": DateTime,
    "USER-DEFINED": Text,
}


def actual_columns(engine: Engine, table: str) -> dict[str, tuple[str, bool]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :table"
            ),
            {"table": table},
        )
        return {r.column_name: (r.data_type, r.is_nullable == "YES") for r in rows}


def check(engine: Engine, table: Table) -> None:
    actual = actual_columns(engine, table.name)
    assert actual, f"table {table.name} does not exist in the migrated schema"
    for column in table.columns:
        assert column.name in actual, f"{table.name}.{column.name} is not in the schema"
        data_type, nullable = actual[column.name]
        expected = COMPATIBLE.get(data_type)
        assert expected is not None, f"{table.name}.{column.name}: unmapped type {data_type}"
        assert isinstance(column.type, expected), (
            f"{table.name}.{column.name} is {data_type} in the schema, declared as {column.type!r}"
        )
        if not column.primary_key:
            assert column.nullable == nullable, (
                f"{table.name}.{column.name}: nullable is {nullable} in the schema"
            )


def test_declared_columns_exist_with_compatible_types(engine: Engine) -> None:
    for table in metadata.tables.values():
        check(engine, table)


def test_tables_this_service_writes_are_declared_in_full(engine: Engine) -> None:
    # An undeclared NOT NULL column would make every insert fail in production.
    for table in OWNED_TABLES:
        assert set(actual_columns(engine, table.name)) == {c.name for c in table.columns}


def test_database_enforces_the_budget_rules(engine: Engine) -> None:
    with engine.connect() as conn:
        constraints = {
            r.conname
            for r in conn.execute(
                text(
                    "SELECT conname FROM pg_constraint "
                    "WHERE conrelid IN ('budgets'::regclass, 'budget_alerts'::regclass)"
                )
            )
        }
        unique_indexes = {
            r.indexname
            for r in conn.execute(
                text(
                    "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' "
                    "AND indexdef LIKE 'CREATE UNIQUE INDEX%' "
                    "AND tablename IN ('budgets', 'budget_alerts')"
                )
            )
        }
    assert "budgets_limit_positive" in constraints
    assert {"budgets_user_category_idx", "budget_alerts_user_category_month_idx"} <= unique_indexes
