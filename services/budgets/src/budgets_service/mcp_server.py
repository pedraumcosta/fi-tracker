"""Read-only MCP tools for budgets (docs/adr/0001, "MCP tools").

Two tools, `list_budgets` and `get_budget_status`, served over streamable
HTTP at `/mcp`. They call the same `service` functions as the HTTP API, so an
MCP client sees exactly what the Budgets page shows.

Authentication is a bearer token of its own kind (`auth.mint_mcp_token`):
it names one user, carries the read scope and is accepted only here. The user
id comes from the verified token and from nowhere else, the same rule as the
HTTP API. The SDK's bearer middleware rejects a request without a valid token
before any tool runs.

There is no write tool, and the tools never send email: reads have no side
effects (docs/adr/0002).
"""

from collections.abc import Callable
from datetime import datetime

import anyio
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from sqlalchemy import Engine
from starlette.applications import Starlette

from budgets_service import service
from budgets_service.auth import MCP_SCOPE, verify_mcp_token
from budgets_service.config import Settings
from budgets_service.schemas import BudgetList, BudgetOut

MCP_PATH = "/mcp"

INSTRUCTIONS = (
    "Monthly category budgets of one Finance Tracker user, read-only. "
    "Amounts are integers in minor units (1234 means 12.34). "
    "A budget is a standing monthly limit for a category; spent covers the current "
    "UTC calendar month and includes the category's sub-categories. Income and "
    "refunds do not reduce spent. States: ok, near_limit (90% to 100% of the limit), "
    "over (spent is above the limit)."
)

READ_ONLY = ToolAnnotations(
    readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False
)


class _TokenVerifier:
    """Adapts `verify_mcp_token` to the SDK's TokenVerifier protocol."""

    def __init__(self, secret: str) -> None:
        self._secret = secret

    async def verify_token(self, token: str) -> AccessToken | None:
        verified = verify_mcp_token(token, self._secret)
        if verified is None:
            return None
        return AccessToken(
            token=token,
            client_id="budgets-mcp-token",
            scopes=[MCP_SCOPE],
            expires_at=verified.expires_at,
            subject=verified.user_id,
        )


def _current_user_id() -> str:
    """The user the request's token names. The bearer middleware has already
    rejected requests without a valid token, so a missing one is a bug."""
    token = get_access_token()
    if token is None or not token.subject or MCP_SCOPE not in token.scopes:
        raise ToolError("Not authenticated.")
    return token.subject


def build_mcp_app(
    settings: Settings, engine: Engine, now: Callable[[], datetime]
) -> tuple[MCPServer, Starlette]:
    """Build the MCP server and its ASGI app. The caller must run
    `server.session_manager.run()` for the lifetime of the app."""
    server = MCPServer(
        name="finance-tracker-budgets",
        instructions=INSTRUCTIONS,
        token_verifier=_TokenVerifier(settings.service_secret),
        auth=AuthSettings(
            # Tokens are minted by this service's own tooling; there is no
            # OAuth authorization server, so no resource metadata is published.
            issuer_url=settings.app_base_url,
            resource_server_url=None,
            required_scopes=[MCP_SCOPE],
        ),
    )

    def _list(user_id: str) -> BudgetList:
        # A read-only transaction: nothing here can write, even by mistake.
        with engine.connect() as conn:
            conn.exec_driver_sql("SET TRANSACTION READ ONLY")
            return service.list_budgets(
                conn, user_id, now=now(), free_max_budgets=settings.free_max_budgets
            )

    @server.tool(
        title="List budgets",
        description=(
            "All of the user's budgets for the current month: category, monthly limit, "
            "spent, left (negative when over) and state, plus how many budgets the "
            "user's plan allows. Amounts are in minor units."
        ),
        annotations=READ_ONLY,
    )
    async def list_budgets() -> BudgetList:
        return await anyio.to_thread.run_sync(_list, _current_user_id())

    @server.tool(
        title="Get budget status",
        description=(
            "The budget of one category for the current month, by category name "
            "(case-insensitive): limit, spent, left and state. Amounts are in minor units."
        ),
        annotations=READ_ONLY,
    )
    async def get_budget_status(category: str) -> BudgetOut:
        budgets = (await anyio.to_thread.run_sync(_list, _current_user_id())).budgets
        wanted = category.strip().casefold()
        matches = [b for b in budgets if b.category_name.casefold() == wanted]
        if len(matches) == 1:
            return matches[0]
        if matches:
            raise ToolError(
                f"Several budgeted categories are named {category!r}. "
                "Use list_budgets to see them all."
            )
        names = ", ".join(b.category_name for b in budgets) or "none"
        raise ToolError(f"No budget for category {category!r}. Budgeted categories: {names}.")

    app = server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        # One self-contained JSON answer per request: no sessions to keep, so
        # the service stays stateless.
        stateless_http=True,
        json_response=True,
    )
    return server, app
