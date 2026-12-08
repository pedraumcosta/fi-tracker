"""Transactional email with the same three modes as the Node app's
`src/server/email.ts`:

- console: prints the message (development default);
- test:    captures messages in memory for tests to read;
- resend:  sends through the Resend HTTP API.

Callers never depend on which mode is active.
"""

import threading
from dataclasses import asdict, dataclass, field
from typing import Protocol

import httpx2

from budgets_service.config import Settings

RESEND_URL = "https://api.resend.com/emails"

# The alert is sent while a database transaction is open (docs/adr/0002), so
# the send must be short.
SEND_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class EmailMessage:
    to: str
    subject: str
    text: str


class EmailSender(Protocol):
    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        """Deliver the message or raise. `idempotency_key` identifies the
        logical email, so a provider that supports it can drop a repeat."""
        ...


class ConsoleSender:
    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:  # noqa: ARG002
        # Raw output on purpose, as in the Node app: printing the message to
        # the development terminal is the delivery for this provider.
        print(
            f"[email] To: {message.to}\n[email] Subject: {message.subject}\n{message.text}",
            flush=True,
        )


@dataclass
class CaptureSender:
    """Keeps messages in memory. Used in test mode and by the tests."""

    _messages: list[EmailMessage] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:  # noqa: ARG002
        with self._lock:
            self._messages.append(message)

    def messages(self, to: str | None = None) -> list[EmailMessage]:
        with self._lock:
            return [m for m in self._messages if to is None or m.to == to]

    def as_json(self, to: str | None = None) -> list[dict[str, str]]:
        return [asdict(m) for m in self.messages(to)]


class ResendSender:
    def __init__(
        self,
        api_key: str,
        sender: str,
        *,
        transport: httpx2.BaseTransport | None = None,
    ) -> None:
        self._sender = sender
        self._client = httpx2.Client(
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=SEND_TIMEOUT_SECONDS,
            transport=transport,
        )

    def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        response = self._client.post(
            RESEND_URL,
            # Resend drops a second request with the same key, which covers
            # the one case the ledger cannot: sent, then the commit failed.
            headers={"Idempotency-Key": idempotency_key},
            json={
                "from": self._sender,
                "to": message.to,
                "subject": message.subject,
                "text": message.text,
            },
        )
        if not response.is_success:
            raise RuntimeError(f"Resend API error {response.status_code}: {response.text[:500]}")


def build_sender(settings: Settings) -> EmailSender:
    provider = settings.email_provider()
    if provider == "test":
        return CaptureSender()
    if provider == "resend":
        if not settings.resend_api_key:
            raise RuntimeError("RESEND_API_KEY must be set when EMAIL_PROVIDER=resend.")
        return ResendSender(settings.resend_api_key, settings.email_from)
    return ConsoleSender()
