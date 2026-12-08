"""Email providers: console, in-memory capture and Resend."""

import json

import httpx2
import pytest

from budgets_service.config import Settings
from budgets_service.email import (
    RESEND_URL,
    SEND_TIMEOUT_SECONDS,
    CaptureSender,
    ConsoleSender,
    EmailMessage,
    ResendSender,
    build_sender,
)

MESSAGE = EmailMessage(to="ana@example.test", subject="Over budget", text="Body")
KEY = "budget-alert/u-1/cat-1/2026-07"


def test_console_provider_prints_the_message(capsys: pytest.CaptureFixture[str]) -> None:
    ConsoleSender().send(MESSAGE, idempotency_key=KEY)
    out = capsys.readouterr().out
    assert "[email] To: ana@example.test" in out
    assert "[email] Subject: Over budget" in out
    assert "Body" in out


def test_capture_provider_keeps_messages_and_filters_by_recipient() -> None:
    sender = CaptureSender()
    sender.send(MESSAGE, idempotency_key=KEY)
    sender.send(EmailMessage(to="bo@example.test", subject="s", text="t"), idempotency_key=KEY)

    assert len(sender.messages()) == 2
    assert sender.messages("ana@example.test") == [MESSAGE]
    assert sender.as_json("ana@example.test") == [
        {"to": "ana@example.test", "subject": "Over budget", "text": "Body"}
    ]


def test_resend_provider_sends_the_message_with_the_idempotency_key() -> None:
    seen: list[httpx2.Request] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(200, json={"id": "email-1"})

    sender = ResendSender(
        "re_secret",
        "Finance Tracker <alerts@example.test>",
        transport=httpx2.MockTransport(handler),
    )
    sender.send(MESSAGE, idempotency_key=KEY)

    (request,) = seen
    assert str(request.url) == RESEND_URL
    assert request.headers["Authorization"] == "Bearer re_secret"
    assert request.headers["Idempotency-Key"] == KEY
    assert json.loads(request.content) == {
        "from": "Finance Tracker <alerts@example.test>",
        "to": "ana@example.test",
        "subject": "Over budget",
        "text": "Body",
    }


def test_resend_provider_raises_when_the_api_refuses() -> None:
    transport = httpx2.MockTransport(lambda _: httpx2.Response(422, text="invalid from"))
    sender = ResendSender("re_secret", "x", transport=transport)
    with pytest.raises(RuntimeError, match="Resend API error 422: invalid from"):
        sender.send(MESSAGE, idempotency_key=KEY)


def test_resend_provider_raises_on_a_network_error() -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectTimeout("timed out", request=request)

    sender = ResendSender("re_secret", "x", transport=httpx2.MockTransport(handler))
    with pytest.raises(httpx2.HTTPError):
        sender.send(MESSAGE, idempotency_key=KEY)


def test_the_send_timeout_is_short() -> None:
    # A database transaction is open during the send (docs/adr/0002).
    assert SEND_TIMEOUT_SECONDS <= 5


def test_provider_is_chosen_from_the_settings() -> None:
    url = "postgres://u:p@localhost:5432/app"

    def make(**env: str) -> Settings:
        return Settings(_env_file=None, **env)  # type: ignore[arg-type]

    assert isinstance(build_sender(make(DATABASE_URL=url)), ConsoleSender)
    assert isinstance(build_sender(make(TEST_MODE="1", TEST_DATABASE_URL=url)), CaptureSender)
    assert isinstance(
        build_sender(make(DATABASE_URL=url, EMAIL_PROVIDER="resend", RESEND_API_KEY="re_x")),
        ResendSender,
    )
