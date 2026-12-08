"""Table definitions for the columns this service reads and writes.

The schema is owned by the Node app's Drizzle migrations (`drizzle/*.sql`);
nothing here creates or alters tables. `tests/test_schema_contract.py` fails
if these definitions drift from the migrated schema.

`budgets` and `budget_alerts` are declared in full, because this service
writes them. The other tables declare only the columns it reads.
"""

from sqlalchemy import Column, Date, DateTime, Integer, MetaData, Table, Text

metadata = MetaData()

users = Table(
    "users",
    metadata,
    Column("id", Text, primary_key=True),
    Column("email", Text, nullable=True),
    Column("email_verified_at", DateTime(timezone=True), nullable=True),
)

categories = Table(
    "categories",
    metadata,
    Column("id", Text, primary_key=True),
    Column("user_id", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("parent_id", Text, nullable=True),
    Column("color", Text, nullable=True),
)

transactions = Table(
    "transactions",
    metadata,
    Column("id", Text, primary_key=True),
    Column("user_id", Text, nullable=False),
    Column("date", Date, nullable=False),
    # Integer minor units; spending is negative.
    Column("amount_minor", Integer, nullable=False),
    Column("category_id", Text, nullable=True),
)

subscriptions = Table(
    "subscriptions",
    metadata,
    Column("user_id", Text, primary_key=True),
    # A Postgres enum (free | pro); read as text.
    Column("plan", Text, nullable=False),
    Column("status", Text, nullable=False),
)

budgets = Table(
    "budgets",
    metadata,
    Column("id", Text, primary_key=True),
    Column("user_id", Text, nullable=False),
    Column("category_id", Text, nullable=False),
    Column("limit_minor", Integer, nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)

budget_alerts = Table(
    "budget_alerts",
    metadata,
    Column("id", Text, primary_key=True),
    Column("user_id", Text, nullable=False),
    Column("category_id", Text, nullable=False),
    Column("month", Text, nullable=False),
    Column("spent_minor", Integer, nullable=False),
    Column("limit_minor", Integer, nullable=False),
    Column("sent_at", DateTime(timezone=True), nullable=False),
)

# Tables this service writes: the contract test requires an exact column match.
OWNED_TABLES = (budgets, budget_alerts)
