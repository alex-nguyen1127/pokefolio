"""The only outbound HTTP path for card providers, with shared request limits."""

import asyncio
from collections import deque
from collections.abc import Callable
from datetime import datetime, timezone
from decimal import Decimal
from email.utils import parsedate_to_datetime
import json
from math import ceil
from threading import BoundedSemaphore, Lock
from time import monotonic

import httpx

from app.cards.types import (
    Deadline, ProviderBusy, ProviderNotFound, ProviderResponseError, ProviderUnavailable,
)

MAX_CONCURRENT_CALLS = 4
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
PAUSE_SECONDS = 60
MAX_PAUSE_SECONDS = 3600
FAILURES_BEFORE_PAUSE = 3
# A call cut off by the request's time budget counts against the provider only if it
# had at least this share of the whole budget (5 of 10 seconds) to answer.
FAIR_SHARE_OF_BUDGET = 0.5


def network_transport() -> httpx.AsyncBaseTransport:
    """Single point where real network access is created; tests replace it."""
    return httpx.AsyncHTTPTransport()


def _reject_constant(_value: str) -> None:
    raise ValueError("Non-finite number")


def _retry_after(value: str | None) -> float:
    if value:
        value = value.strip()
        try:
            if value.isascii() and value.isdigit():
                seconds = float(value)
            else:
                seconds = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
            return min(max(seconds, 0), MAX_PAUSE_SECONDS)
        except (TypeError, ValueError, OverflowError):
            pass
    return PAUSE_SECONDS


class ProviderGateway:
    """Process-local limits for one development worker; counts reset on restart."""

    def __init__(self, *, clock: Callable[[], float] = monotonic, calls_per_minute: int = 60,
                 max_response_bytes: int | None = None) -> None:
        self._clock = clock
        self.max_response_bytes = max_response_bytes
        self.calls_per_minute = calls_per_minute
        self._slots = BoundedSemaphore(MAX_CONCURRENT_CALLS)
        self._lock = Lock()
        self._calls: deque[float] = deque()
        self._paused_until = 0.0
        self._failures = 0

    def get_json(self, url: str, deadline: Deadline) -> object:
        """GET once, without retries or redirects, and decode numbers as decimals."""
        body = self._get(url, deadline)
        try:
            return json.loads(body, parse_float=Decimal, parse_constant=_reject_constant)
        except (ValueError, RecursionError):
            raise ProviderResponseError("Invalid JSON") from None

    def get_text(self, url: str, deadline: Deadline) -> str:
        """The same single GET and limits, for an answer that is plain text."""
        try:
            return self._get(url, deadline).decode("utf-8")
        except UnicodeDecodeError:
            raise ProviderResponseError("Invalid text") from None

    def _get(self, url: str, deadline: Deadline) -> bytes:
        if not self._slots.acquire(timeout=deadline.remaining()):
            raise ProviderBusy("Timed out waiting for a request slot")
        try:
            remaining = deadline.remaining()
            if remaining <= 0:
                raise ProviderBusy("Request time budget used up")
            self._admit()
            try:
                status, retry_after, body = asyncio.run(
                    asyncio.wait_for(self._fetch(url), remaining))
            except (asyncio.TimeoutError, TimeoutError):
                if remaining >= deadline.seconds * FAIR_SHARE_OF_BUDGET:
                    self._failed()
                raise ProviderUnavailable("Provider did not answer") from None
            except (httpx.HTTPError, OSError):
                self._failed()
                raise ProviderUnavailable("Provider did not answer") from None
        finally:
            self._slots.release()

        if status == 429:
            self._pause(_retry_after(retry_after))
            raise ProviderBusy("Provider asked us to slow down")
        if status >= 500:
            self._failed()
            raise ProviderUnavailable("Provider error")
        with self._lock:
            self._failures = 0
        if status == 404:
            raise ProviderNotFound
        if status != 200:
            raise ProviderResponseError(f"Unexpected status {status}")
        return body

    async def _fetch(self, url: str) -> tuple[int, str | None, bytes]:
        async with httpx.AsyncClient(
            transport=network_transport(), follow_redirects=False, trust_env=False, timeout=None,
        ) as client:
            async with client.stream("GET", url, headers={
                "Accept": "application/json", "User-Agent": "card-client",
            }) as response:
                body = bytearray()
                limit = self.max_response_bytes or MAX_RESPONSE_BYTES
                if response.status_code == 200:
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > limit:
                            raise ProviderResponseError("Response too large")
                return response.status_code, response.headers.get("retry-after"), bytes(body)

    def paused(self) -> bool:
        with self._lock:
            return self._clock() < self._paused_until

    def background_room(self) -> int:
        """Calls a background task may make now; half of each minute is left for people."""
        with self._lock:
            now = self._clock()
            if now < self._paused_until:
                return 0
            recent = sum(1 for at in self._calls if at > now - 60)
            return max(max(self.calls_per_minute // 2, 1) - recent, 0)

    def _admit(self) -> None:
        with self._lock:
            now = self._clock()
            if now < self._paused_until:
                raise ProviderBusy(f"Paused for {ceil(self._paused_until - now)} seconds")
            while self._calls and self._calls[0] <= now - 60:
                self._calls.popleft()
            if len(self._calls) >= self.calls_per_minute:
                raise ProviderBusy("Per-minute request limit reached")
            self._calls.append(now)

    def _failed(self) -> None:
        with self._lock:
            self._failures += 1
            if self._failures >= FAILURES_BEFORE_PAUSE:
                self._failures = 0
                self._paused_until = max(self._paused_until, self._clock() + PAUSE_SECONDS)

    def _pause(self, seconds: float) -> None:
        with self._lock:
            self._paused_until = max(self._paused_until, self._clock() + seconds)
