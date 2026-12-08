"""The service trusts only a valid, short-lived token from the Node app."""

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from fastapi.testclient import TestClient

from budgets_service.auth import AUDIENCE, ISSUER, mint_token

from .conftest import TEST_SECRET, World, auth


def _token(**overrides: object) -> str:
    now = datetime.now(UTC)
    claims: dict[str, object] = {
        "sub": "someone",
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "exp": now + timedelta(seconds=60),
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, TEST_SECRET, algorithm="HS256")


def test_a_valid_token_is_accepted(client: TestClient, world: World) -> None:
    user = world.user()
    assert client.get("/budgets", headers=auth(user)).status_code == 200


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Authorization": ""},
        {"Authorization": "Bearer"},
        {"Authorization": "Bearer not-a-token"},
        {"Authorization": f"Basic {_token()}"},
    ],
    ids=["missing", "empty", "no-token", "garbage", "wrong-scheme"],
)
def test_missing_or_malformed_credentials_are_rejected(
    client: TestClient, headers: dict[str, str]
) -> None:
    response = client.get("/budgets", headers=headers)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


@pytest.mark.parametrize(
    "token",
    [
        jwt.encode(
            {
                "sub": "someone",
                "iss": ISSUER,
                "aud": AUDIENCE,
                "iat": datetime.now(UTC),
                "exp": datetime.now(UTC) + timedelta(seconds=60),
            },
            "a-different-secret-0123456789abcdef-xyz",
            algorithm="HS256",
        ),
        _token(exp=datetime.now(UTC) - timedelta(seconds=1)),
        _token(aud="some-other-service"),
        _token(iss="someone-else"),
        _token(sub=None),
        _token(sub=""),
        _token(exp=None),
        _token(iat=None),
    ],
    ids=[
        "wrong-secret",
        "expired",
        "wrong-audience",
        "wrong-issuer",
        "no-subject",
        "empty-subject",
        "no-expiry",
        "no-issued-at",
    ],
)
def test_invalid_tokens_are_rejected(client: TestClient, token: str) -> None:
    response = client.get("/budgets", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_an_unsigned_token_is_rejected(client: TestClient) -> None:
    # "alg: none" must never be accepted.
    now = datetime.now(UTC)
    unsigned = jwt.encode(
        {
            "sub": "someone",
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": now,
            "exp": now + timedelta(seconds=60),
        },
        key="",
        algorithm="none",
    )
    response = client.get("/budgets", headers={"Authorization": f"Bearer {unsigned}"})
    assert response.status_code == 401


def test_minted_tokens_expire_after_a_minute() -> None:
    issued = datetime.now(UTC)
    claims = jwt.decode(
        mint_token("someone", TEST_SECRET, issued),
        TEST_SECRET,
        algorithms=["HS256"],
        audience=AUDIENCE,
    )
    assert claims["exp"] - claims["iat"] == 60


def test_health_needs_no_token(client: TestClient) -> None:
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/health/ready").json() == {"status": "ready"}


def test_the_request_id_is_echoed_or_generated(client: TestClient) -> None:
    echoed = client.get("/health", headers={"x-request-id": "req-123"})
    assert echoed.headers["x-request-id"] == "req-123"
    assert client.get("/health").headers["x-request-id"]


# Minted by the Node app's mintServiceToken("user-1", TEST_SECRET) at
# 2026-07-15T12:00:00Z. The same literal is asserted in
# tests/budgets-client.test.ts, so the two implementations cannot drift apart.
NODE_TOKEN = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiJ1c2VyLTEiLCJpc3MiOiJmaW5hbmNlLXRyYWNrZXItYXBwIiwiYXVkIjoiYnVkZ2V0cy1zZXJ2aWNlIiwi"
    "aWF0IjoxNzg0MTE2ODAwLCJleHAiOjE3ODQxMTY4NjB9."
    "rm2lBv4T9tz5hiieq1iYokhTMJbzlTrljmqmeEYkbGc"
)


def test_a_token_minted_by_the_node_app_verifies() -> None:
    # Signature, issuer, audience and required claims are all checked; only
    # the expiry is not, because the vector is fixed in time.
    claims = jwt.decode(
        NODE_TOKEN,
        TEST_SECRET,
        algorithms=["HS256"],
        audience=AUDIENCE,
        issuer=ISSUER,
        options={"require": ["exp", "iat", "sub", "aud", "iss"], "verify_exp": False},
    )
    assert claims["sub"] == "user-1"
    assert claims["exp"] - claims["iat"] == 60
    # And Python mints the identical token for the same inputs.
    issued = datetime(2026, 7, 15, 12, 0, tzinfo=UTC)
    assert (
        jwt.decode(
            mint_token("user-1", TEST_SECRET, issued),
            TEST_SECRET,
            algorithms=["HS256"],
            audience=AUDIENCE,
            options={"verify_exp": False},
        )
        == claims
    )


def test_the_node_vector_is_rejected_once_expired(client: TestClient) -> None:
    response = client.get("/budgets", headers={"Authorization": f"Bearer {NODE_TOKEN}"})
    assert response.status_code == 401
