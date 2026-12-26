"""Let simultaneous requests for one missing item share a single provider call."""

from collections.abc import Callable, Hashable
from threading import Lock
from typing import TypeVar

from app.cards.types import ProviderError, ProviderUnavailable

Result = TypeVar("Result")


class _Flight:
    def __init__(self) -> None:
        self.lock = Lock()
        self.users = 0
        self.failures = 0
        self.error: ProviderError | None = None


class SingleFlight:
    """One caller per key at a time. ``load`` must re-check the cache first.

    Callers that were waiting while the leader failed receive the same failure
    instead of calling the provider again. Works within one worker only.
    """

    def __init__(self) -> None:
        self._lock = Lock()
        self._flights: dict[Hashable, _Flight] = {}

    def run(self, key: Hashable, load: Callable[[], Result], timeout: float) -> Result:
        with self._lock:
            flight = self._flights.setdefault(key, _Flight())
            flight.users += 1
            seen = flight.failures
        try:
            if not flight.lock.acquire(timeout=timeout):
                raise ProviderUnavailable("Timed out waiting for the same item")
            try:
                if flight.failures != seen:
                    raise flight.error
                try:
                    return load()
                except ProviderError as error:
                    flight.failures += 1
                    flight.error = error
                    raise
            finally:
                flight.lock.release()
        finally:
            with self._lock:
                flight.users -= 1
                if not flight.users:
                    del self._flights[key]
