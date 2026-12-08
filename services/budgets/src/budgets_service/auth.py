"""Service-to-service authentication.

This service is private: only the Node app calls it. The Node app has already
authenticated the browser session, and vouches for the user with a short-lived
HS256 token signed with a shared secret. The token is the only source of the
user id; nothing in a request body or query string can name a user.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from fastapi import Header, Request

from budgets_service.config import Settings
from budgets_service.errors import unauthorized

ISSUER = "finance-tracker-app"
AUDIENCE = "budgets-service"
ALGORITHM = "HS256"
# Tokens are minted per request by the Node app; a minute covers clock skew.
TOKEN_TTL = timedelta(seconds=60)


def verify_token(token: str, secret: str) -> str:
    """Return the user id the token vouches for, or raise 401."""
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=[ALGORITHM],
            audience=AUDIENCE,
            issuer=ISSUER,
            options={"require": ["exp", "iat", "sub", "aud", "iss"]},
        )
    except jwt.PyJWTError as exc:
        raise unauthorized() from exc
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject:
        raise unauthorized()
    return subject


def mint_token(user_id: str, secret: str, now: datetime | None = None) -> str:
    """Mint a token the way the Node app does. Used by tests and tooling; the
    Node implementation lives in src/server/budgets-client.server.ts."""
    issued = now or datetime.now(UTC)
    return jwt.encode(
        {
            "sub": user_id,
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": issued,
            "exp": issued + TOKEN_TTL,
        },
        secret,
        algorithm=ALGORITHM,
    )


# --- MCP tokens ---------------------------------------------------------
#
# An MCP client has no browser session, so it cannot get the 60-second token
# the Node app mints per request. For the MCP endpoint a separate kind of
# token is minted by tooling (`budgets_service.mcp_token`). It has its own
# audience, so it is useless against the HTTP API, and the API's tokens are
# useless against MCP. It carries only the read scope and lives hours, not
# months. This is demo-grade authentication: real per-user access (OAuth or
# revocable access tokens) is a feature of its own (docs/adr/0001).

MCP_AUDIENCE = "budgets-mcp"
MCP_SCOPE = "budgets:read"
MCP_DEFAULT_TTL = timedelta(hours=8)
MCP_MAX_TTL = timedelta(hours=24)


@dataclass(frozen=True)
class McpToken:
    user_id: str
    expires_at: int


def mint_mcp_token(
    user_id: str,
    secret: str,
    ttl: timedelta = MCP_DEFAULT_TTL,
    now: datetime | None = None,
) -> str:
    """Mint a read-only token for the MCP endpoint, for one user."""
    if ttl <= timedelta(0) or ttl > MCP_MAX_TTL:
        raise ValueError(f"An MCP token may live at most {MCP_MAX_TTL}.")
    issued = now or datetime.now(UTC)
    return jwt.encode(
        {
            "sub": user_id,
            "iss": ISSUER,
            "aud": MCP_AUDIENCE,
            "scope": MCP_SCOPE,
            "iat": issued,
            "exp": issued + ttl,
        },
        secret,
        algorithm=ALGORITHM,
    )


def verify_mcp_token(token: str, secret: str) -> McpToken | None:
    """The user an MCP token names, or None when it is not acceptable: bad
    signature, expired, wrong audience or issuer, missing the read scope, or
    issued with a longer life than MCP_MAX_TTL."""
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=[ALGORITHM],
            audience=MCP_AUDIENCE,
            issuer=ISSUER,
            options={"require": ["exp", "iat", "sub", "aud", "iss"]},
        )
    except jwt.PyJWTError:
        return None
    subject = claims.get("sub")
    issued, expires = claims.get("iat"), claims.get("exp")
    if not isinstance(subject, str) or not subject:
        return None
    if claims.get("scope") != MCP_SCOPE:
        return None
    if not isinstance(issued, int) or not isinstance(expires, int):
        return None
    if expires - issued > MCP_MAX_TTL.total_seconds():
        return None
    return McpToken(user_id=subject, expires_at=expires)


def current_user_id(
    request: Request,
    authorization: str | None = Header(default=None),
) -> str:
    """FastAPI dependency: the authenticated user id for this request."""
    if not authorization:
        raise unauthorized()
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise unauthorized()
    settings: Settings = request.app.state.settings
    return verify_token(token.strip(), settings.service_secret)
