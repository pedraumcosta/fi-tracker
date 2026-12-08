"""Service-to-service authentication.

This service is private: only the Node app calls it. The Node app has already
authenticated the browser session, and vouches for the user with a short-lived
HS256 token signed with a shared secret. The token is the only source of the
user id; nothing in a request body or query string can name a user.
"""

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
