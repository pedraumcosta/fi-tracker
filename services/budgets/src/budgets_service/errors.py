"""API errors with stable machine-readable codes.

The Node app maps `code` to a localized message, so codes are part of the
contract between the two processes; `message` is for logs and debugging.
"""

from typing import Any, Literal, get_args

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

# Every code this service can answer with. The list is part of the contract
# with the Node app (contract.py, contract.json): adding one here fails the
# contract tests on both sides until the Node app knows it too.
ErrorCode = Literal[
    "unauthorized",
    "budget_not_found",
    "category_not_found",
    "budget_exists",
    "budget_limit_reached",
    "validation_error",
]
ERROR_CODES: tuple[str, ...] = get_args(ErrorCode)


class ApiError(Exception):
    def __init__(self, status: int, code: ErrorCode, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra


def unauthorized(message: str = "Missing or invalid service token") -> ApiError:
    return ApiError(401, "unauthorized", message)


def budget_not_found() -> ApiError:
    # Also returned for another user's budget: cross-tenant access must be
    # indistinguishable from "not found".
    return ApiError(404, "budget_not_found", "Budget not found")


def category_not_found() -> ApiError:
    return ApiError(404, "category_not_found", "Category not found")


def budget_exists() -> ApiError:
    return ApiError(409, "budget_exists", "This category already has a budget")


def budget_limit_reached(limit: int) -> ApiError:
    return ApiError(
        403,
        "budget_limit_reached",
        f"The free plan is limited to {limit} budgets. Upgrade to Pro for unlimited budgets.",
        limit=limit,
    )


def _body(code: ErrorCode, message: str, **extra: Any) -> dict[str, Any]:
    return {"error": {"code": code, "message": message, **extra}}


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status, content=_body(exc.code, exc.message, **exc.extra)
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        fields = sorted({str(e["loc"][-1]) for e in exc.errors() if e.get("loc")})
        return JSONResponse(
            status_code=422,
            content=_body("validation_error", "Invalid request", fields=fields),
        )
