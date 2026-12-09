"""The committed contract file is what the code says, and every error the
service can raise uses a code from it."""

import inspect

from fastapi.testclient import TestClient

from budgets_service import errors
from budgets_service.contract import CONTRACT_PATH, build_contract, render

from .conftest import World, auth


def test_the_committed_contract_is_up_to_date() -> None:
    assert CONTRACT_PATH.read_text() == render(), (
        "contract.json is out of date. Run `uv run python -m budgets_service.contract` "
        "and update the Node app (tests/budgets-contract.test.ts will say where)."
    )


def test_every_error_constructor_uses_a_listed_code() -> None:
    constructors = [
        fn
        for name, fn in inspect.getmembers(errors, inspect.isfunction)
        if fn.__module__ == errors.__name__
        and not name.startswith("_")
        and name != "install_error_handlers"
    ]
    codes = set()
    for fn in constructors:
        params = inspect.signature(fn).parameters
        required = [p for p in params.values() if p.default is inspect.Parameter.empty]
        codes.add(fn(*[3 for _ in required]).code)
    # validation_error is produced by the request validation handler.
    assert codes | {"validation_error"} == set(errors.ERROR_CODES)


def test_a_validation_failure_answers_with_the_listed_code(
    client: TestClient, world: World
) -> None:
    response = client.post("/budgets", json={"limit_minor": "x"}, headers=auth(world.user()))
    assert response.status_code == 422
    assert response.json()["error"]["code"] in build_contract()["error_codes"]


def test_the_example_response_is_what_the_api_returns(client: TestClient, world: World) -> None:
    """The example the Node app parses has the same keys as a real response."""
    body = client.get("/budgets", headers=auth(world.user())).json()
    example = build_contract()["example_budget_list"]
    assert set(body) == set(example)
    assert set(body["usage"]) == set(example["usage"])
