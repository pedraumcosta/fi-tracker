"""Mint a read-only MCP token for one user (demo tooling).

    pnpm run mcp:token --email you@example.com [--hours 8]

(`scripts/mcp-token.mjs` runs this module with the same database default as
`pnpm run dev`.)

Prints only the token on stdout, so it can be used in a command substitution.
Whoever runs this holds the service secret and the database, which is the
same trust as running the service itself. See `auth.mint_mcp_token` for what
the token allows.
"""

import argparse
import sys
from datetime import timedelta

from sqlalchemy import Engine, func, select

from budgets_service.auth import MCP_DEFAULT_TTL, MCP_MAX_TTL, mint_mcp_token
from budgets_service.config import get_settings
from budgets_service.db import build_engine
from budgets_service.tables import users


def token_for_email(engine: Engine, email: str, secret: str, ttl: timedelta) -> str:
    """A token for the user with this email address (case-insensitive)."""
    with engine.connect() as conn:
        ids = (
            conn.execute(select(users.c.id).where(func.lower(users.c.email) == email.lower()))
            .scalars()
            .all()
        )
    if len(ids) != 1:
        raise LookupError(f"No user with the email address {email!r}.")
    return mint_mcp_token(ids[0], secret, ttl)


def main(argv: list[str] | None = None) -> int:
    max_hours = MCP_MAX_TTL.total_seconds() / 3600
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--email", required=True, help="email address of the user")
    parser.add_argument(
        "--hours",
        type=float,
        default=MCP_DEFAULT_TTL.total_seconds() / 3600,
        help=f"lifetime in hours (default %(default)g, at most {max_hours:g})",
    )
    args = parser.parse_args(argv)

    settings = get_settings()
    if not settings.mcp_enabled:
        print("The MCP endpoint is not available in production.", file=sys.stderr)
        return 1
    try:
        settings.validate_for_startup()
        database_url = settings.resolved_database_url()
    except RuntimeError as exc:
        # A missing or unsafe setting: say which, without a traceback.
        print(str(exc), file=sys.stderr)
        return 1
    engine = build_engine(database_url)
    try:
        token = token_for_email(
            engine, args.email, settings.service_secret, timedelta(hours=args.hours)
        )
    except (LookupError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    finally:
        engine.dispose()
    print(token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
