"""The read-only MCP endpoint: two tools, one user per token."""

from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from budgets_service import mcp_token
from budgets_service.app import create_app
from budgets_service.auth import (
    ISSUER,
    MCP_AUDIENCE,
    MCP_MAX_TTL,
    MCP_SCOPE,
    mint_mcp_token,
    mint_token,
    verify_mcp_token,
)
from budgets_service.config import Settings
from budgets_service.mcp_token import token_for_email

from .conftest import TEST_SECRET, CreateBudget, Outbox, World, auth

# The SDK refuses Host headers other than localhost (DNS rebinding
# protection), so the test client names one.
BASE = {"Accept": "application/json, text/event-stream", "Host": "127.0.0.1:8787"}


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def mcp_auth(user_id: str) -> dict[str, str]:
    return bearer(mint_mcp_token(user_id, TEST_SECRET))


def rpc(
    client: TestClient, headers: dict[str, str], method: str, params: dict[str, Any] | None = None
) -> Any:
    body: dict[str, Any] = {"jsonrpc": "2.0", "id": 1, "method": method}
    if params is not None:
        body["params"] = params
    return client.post("/mcp", json=body, headers={**BASE, **headers})


def call(client: TestClient, user_id: str, tool: str, **arguments: Any) -> dict[str, Any]:
    response = rpc(client, mcp_auth(user_id), "tools/call", {"name": tool, "arguments": arguments})
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()["result"]
    return result


def raw_token(**overrides: object) -> str:
    now = datetime.now(UTC)
    claims: dict[str, object] = {
        "sub": "someone",
        "iss": ISSUER,
        "aud": MCP_AUDIENCE,
        "scope": MCP_SCOPE,
        "iat": now,
        "exp": now + timedelta(hours=1),
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, TEST_SECRET, algorithm="HS256")


# --- tools ---------------------------------------------------------------


def test_exactly_two_read_only_tools_are_offered(client: TestClient, world: World) -> None:
    response = rpc(client, mcp_auth(world.user()), "tools/list")
    assert response.status_code == 200
    tools = {t["name"]: t for t in response.json()["result"]["tools"]}
    assert set(tools) == {"list_budgets", "get_budget_status"}
    for tool in tools.values():
        assert tool["annotations"]["readOnlyHint"] is True
        assert tool["annotations"]["destructiveHint"] is False


def test_list_budgets_matches_the_http_api(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    groceries = world.category(user, "Groceries")
    alcohol = world.category(user, "Alcohol", parent=groceries)
    transport = world.category(user, "Transport")
    create_budget(user, groceries, 10_000)
    create_budget(user, transport, 5_000)
    world.transaction(user, -9_500, alcohol)  # sub-category spending
    world.transaction(user, 2_000, groceries)  # a refund: ignored

    result = call(client, user, "list_budgets")

    assert result["isError"] is False
    assert result["structuredContent"] == client.get("/budgets", headers=auth(user)).json()
    by_name = {b["category_name"]: b for b in result["structuredContent"]["budgets"]}
    assert by_name["Groceries"]["spent_minor"] == 9_500
    assert by_name["Groceries"]["left_minor"] == 500
    assert by_name["Groceries"]["state"] == "near_limit"
    assert by_name["Transport"]["state"] == "ok"
    assert result["structuredContent"]["usage"] == {"plan": "free", "count": 2, "max": 3}


def test_get_budget_status_finds_a_budget_by_category_name(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    groceries = world.category(user, "Groceries")
    create_budget(user, groceries, 10_000)
    world.transaction(user, -12_000, groceries)

    result = call(client, user, "get_budget_status", category="  groceries ")

    assert result["isError"] is False
    status = result["structuredContent"]
    assert status["category_name"] == "Groceries"
    assert (status["limit_minor"], status["spent_minor"], status["left_minor"]) == (
        10_000,
        12_000,
        -2_000,
    )
    assert status["state"] == "over"


def test_get_budget_status_for_an_unbudgeted_category_is_a_tool_error(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    create_budget(user, world.category(user, "Groceries"), 10_000)
    world.category(user, "Transport")

    result = call(client, user, "get_budget_status", category="Transport")

    assert result["isError"] is True
    message = result["content"][0]["text"]
    assert "No budget for category 'Transport'" in message
    assert "Groceries" in message


def test_two_budgeted_categories_with_one_name_are_reported_not_guessed(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    user = world.user()
    home = world.category(user, "Home")
    create_budget(user, world.category(user, "Other"), 1_000)
    create_budget(user, world.category(user, "Other", parent=home), 2_000)

    result = call(client, user, "get_budget_status", category="Other")

    assert result["isError"] is True
    assert "Several budgeted categories" in result["content"][0]["text"]


# --- tenancy -------------------------------------------------------------


def test_a_token_sees_only_its_own_users_budgets(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    alice, bob = world.user(), world.user()
    create_budget(alice, world.category(alice, "Groceries"), 10_000)
    create_budget(bob, world.category(bob, "Travel"), 70_000)

    for _ in range(3):  # interleaved: one user's request must not leak into the next
        mine = call(client, alice, "list_budgets")["structuredContent"]["budgets"]
        theirs = call(client, bob, "list_budgets")["structuredContent"]["budgets"]
        assert [b["category_name"] for b in mine] == ["Groceries"]
        assert [b["category_name"] for b in theirs] == ["Travel"]

    result = call(client, alice, "get_budget_status", category="Travel")
    assert result["isError"] is True
    assert "Travel" not in result["content"][0]["text"].split("Budgeted categories:")[1]


def test_a_tool_argument_cannot_name_another_user(
    client: TestClient, world: World, create_budget: CreateBudget
) -> None:
    alice, bob = world.user(), world.user()
    create_budget(bob, world.category(bob, "Travel"), 70_000)

    response = rpc(
        client,
        mcp_auth(alice),
        "tools/call",
        {"name": "list_budgets", "arguments": {"user_id": bob}},
    )

    payload = response.json()
    budgets = payload.get("result", {}).get("structuredContent", {}).get("budgets", [])
    assert budgets == []
    assert "Travel" not in response.text


# --- reads have no side effects --------------------------------------------


def test_the_tools_send_no_email_and_write_nothing(
    client: TestClient, world: World, engine: Engine, outbox: Outbox
) -> None:
    user = world.user(verified=True)
    groceries = world.category(user, "Groceries")
    # Straight into the table: an over-budget budget nothing has evaluated yet.
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO budgets (id, user_id, category_id, limit_minor) "
                "VALUES (:id, :user, :category, 1000)"
            ),
            {"id": f"b-{user}", "user": user, "category": groceries},
        )
    world.transaction(user, -5_000, groceries)

    assert call(client, user, "list_budgets")["structuredContent"]["budgets"][0]["state"] == "over"
    assert call(client, user, "get_budget_status", category="Groceries")["isError"] is False

    assert outbox.messages(world.email_of(user)) == []
    with engine.connect() as conn:
        alerts = conn.execute(
            text("SELECT count(*) FROM budget_alerts WHERE user_id = :user"), {"user": user}
        ).scalar_one()
    assert alerts == 0


# --- authentication --------------------------------------------------------


def test_a_request_without_a_token_is_rejected(client: TestClient) -> None:
    response = rpc(client, {}, "tools/list")
    assert response.status_code == 401
    assert response.headers["www-authenticate"].startswith("Bearer")


def test_the_node_apps_service_token_is_not_accepted_by_mcp(
    client: TestClient, world: World
) -> None:
    assert rpc(client, auth(world.user()), "tools/list").status_code == 401


def test_an_mcp_token_is_not_accepted_by_the_http_api(client: TestClient, world: World) -> None:
    user = world.user()
    headers = mcp_auth(user)
    assert client.get("/budgets", headers=headers).status_code == 401
    assert (
        client.post(
            "/budgets", json={"category_id": "x", "limit_minor": 100}, headers=headers
        ).status_code
        == 401
    )
    assert client.post("/internal/alerts/evaluate", headers=headers).status_code == 401


@pytest.mark.parametrize(
    "token",
    [
        raw_token(scope=None),
        raw_token(scope="budgets:write"),
        raw_token(aud="budgets-service"),
        raw_token(iss="someone-else"),
        raw_token(sub=None),
        raw_token(exp=datetime.now(UTC) - timedelta(seconds=5)),
        raw_token(exp=datetime.now(UTC) + MCP_MAX_TTL + timedelta(hours=1)),
        jwt.encode(
            {
                "sub": "someone",
                "iss": ISSUER,
                "aud": MCP_AUDIENCE,
                "scope": MCP_SCOPE,
                "iat": datetime.now(UTC),
                "exp": datetime.now(UTC) + timedelta(hours=1),
            },
            "another-secret-that-is-long-enough-0123456789",
            algorithm="HS256",
        ),
        "not-a-token",
    ],
    ids=[
        "no-scope",
        "wrong-scope",
        "service-audience",
        "wrong-issuer",
        "no-subject",
        "expired",
        "lives-too-long",
        "wrong-secret",
        "garbage",
    ],
)
def test_unacceptable_tokens_are_rejected(client: TestClient, token: str) -> None:
    assert verify_mcp_token(token, TEST_SECRET) is None
    assert rpc(client, bearer(token), "tools/list").status_code == 401


def test_a_minted_token_names_its_user_and_expires() -> None:
    now = datetime.now(UTC)
    verified = verify_mcp_token(
        mint_mcp_token("u-1", TEST_SECRET, timedelta(hours=2), now), TEST_SECRET
    )
    assert verified is not None
    assert verified.user_id == "u-1"
    assert verified.expires_at == int(now.timestamp()) + 7200


@pytest.mark.parametrize("ttl", [timedelta(0), timedelta(hours=-1), MCP_MAX_TTL + timedelta(1)])
def test_a_token_cannot_be_minted_without_a_bounded_life(ttl: timedelta) -> None:
    with pytest.raises(ValueError, match="at most"):
        mint_mcp_token("u-1", TEST_SECRET, ttl)


def test_the_service_token_and_the_mcp_token_are_different_kinds() -> None:
    assert verify_mcp_token(mint_token("u-1", TEST_SECRET), TEST_SECRET) is None


# --- tooling and configuration ---------------------------------------------


def test_the_token_tool_finds_the_user_by_email(
    client: TestClient, world: World, engine: Engine
) -> None:
    user = world.user(verified=True)
    token = token_for_email(engine, world.email_of(user).upper(), TEST_SECRET, timedelta(hours=1))
    verified = verify_mcp_token(token, TEST_SECRET)
    assert verified is not None
    assert verified.user_id == user
    assert rpc(client, bearer(token), "tools/list").status_code == 200


def test_the_token_tool_refuses_an_unknown_email(engine: Engine) -> None:
    with pytest.raises(LookupError, match="No user"):
        token_for_email(engine, "nobody@example.test", TEST_SECRET, timedelta(hours=1))


def test_the_token_tool_names_a_missing_setting_without_a_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # What a reviewer gets when no database is configured: one line that
    # says which setting, and exit code 1.
    no_database = Settings(_env_file=None, DATABASE_URL=None, TEST_MODE=False)
    monkeypatch.setattr(mcp_token, "get_settings", lambda: no_database)

    assert mcp_token.main(["--email", "someone@example.test"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "DATABASE_URL must be set" in captured.err


def test_the_endpoint_is_not_mounted_in_production(engine: Engine, database_url: str) -> None:
    production = Settings(
        _env_file=None,
        NODE_ENV="production",
        DATABASE_URL=database_url,
        BUDGETS_SERVICE_SECRET=TEST_SECRET,
        EMAIL_PROVIDER="resend",
        RESEND_API_KEY="re_test",
        EMAIL_FROM="Finance Tracker <no-reply@example.test>",
        APP_BASE_URL="https://app.example.test",
        LOG_LEVEL="warning",
    )
    assert production.mcp_enabled is False
    with TestClient(create_app(production, engine, Outbox())) as client:
        response = rpc(client, mcp_auth("anyone"), "tools/list")
        assert response.status_code == 404
        assert client.get("/health").status_code == 200
