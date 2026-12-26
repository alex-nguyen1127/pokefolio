"""Once a UTC day, check the prices of owned cards while the app is running.

Runs in its own thread, so provider calls never block the event loop. It is
started only when ``POKEFOLIO_DAILY_PRICES=true``. Only error types are logged.
"""

from collections.abc import Callable
from datetime import datetime, timezone
import logging
from threading import Event, Thread

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes.cards import card_setting
from app.cards.flight import SingleFlight
from app.cards.gateway import ProviderGateway
from app.cards.registry import configured_provider
from app.cards.service import CARD_TTL, CardService
from app.cards.storage import utc
from app.cards.types import ProviderBusy
from app.models import Card, CardExternalId, Transaction
from app.services.portfolio import net_quantity_column

START_SECONDS = 10  # So that quick restarts, as on hot reload, do not each check.
ROUND_SECONDS = 3600
BATCH_SIZE = 5
PAUSE_SECONDS = 10
STOP_SECONDS = 2
logger = logging.getLogger(__name__)


class DailyPriceCheck:
    def __init__(
        self, open_session: Callable[[], Session], gateway: ProviderGateway,
        flights: SingleFlight, failures: dict[tuple[str, str], datetime],
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        wait: Callable[[float], bool] | None = None,
    ) -> None:
        """``wait(seconds)`` pauses and returns True when the check should end."""
        self.open_session = open_session
        self.gateway = gateway
        self.flights = flights
        self.failures = failures  # Shared with "Refresh prices".
        self.clock = clock
        self.stopping = Event()
        self.wait = wait or self.stopping.wait
        self._thread: Thread | None = None

    def start(self) -> None:
        self._thread = Thread(target=self.run, name="daily-prices", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Ask the thread to end. A provider call still in flight is not waited for."""
        self.stopping.set()
        if self._thread:
            self._thread.join(STOP_SECONDS)

    def run(self) -> None:
        delay = START_SECONDS
        while not self.wait(delay):
            delay = ROUND_SECONDS
            try:
                self.run_round()
            except Exception as error:  # The app carries on whatever goes wrong.
                logger.warning("Daily price check failed: %s", type(error).__name__)

    def run_round(self) -> None:
        """Try each card that is due once; failures wait for the next round."""
        self.gateway.calls_per_minute = card_setting("CARD_API_CALLS_PER_MINUTE", 60, 600)
        key, provider = configured_provider(self.gateway)
        for number, (card_id, external_id) in enumerate(self._due(key)):
            if number and not number % BATCH_SIZE and self.wait(PAUSE_SECONDS):
                return
            while not self.gateway.background_room():
                if self.gateway.paused() or self.wait(PAUSE_SECONDS):
                    return
            if self.stopping.is_set():
                return
            with self.open_session() as session:
                service = CardService(
                    session, key, provider, self.flights, page_size=1, clock=self.clock)
                try:
                    service.refresh_due(card_id, external_id, self._day_start())
                except ProviderBusy:
                    return  # Paused or limited: the rest stay due and are not failures.
                except Exception as error:
                    logger.warning("Daily price check of a card failed: %s", type(error).__name__)
                    self.failures[key, card_id] = self.clock()
                else:
                    self.failures.pop((key, card_id), None)

    def _day_start(self) -> datetime:
        return self.clock().astimezone(timezone.utc).replace(
            hour=0, minute=0, second=0, microsecond=0)

    def _due(self, key: str) -> list[tuple[str, str]]:
        """Owned, linked cards not checked this UTC day: oldest first, recent failures last."""
        owned = (select(Transaction.card_id)
                 .where(Transaction.card_id.is_not(None))  # Cards only.
                 .group_by(Transaction.user_id, Transaction.card_id)
                 .having(net_quantity_column() > 0))
        with self.open_session() as session, session.begin():
            rows = session.execute(
                select(Card.id, Card.checked_at, CardExternalId.external_id)
                .join(CardExternalId, CardExternalId.card_id == Card.id)
                .where(CardExternalId.provider == key, Card.id.in_(owned))
            ).all()
        today, cutoff = self._day_start(), self.clock() - CARD_TTL

        def turn(row: tuple) -> tuple:
            card_id, checked, _ = row
            failed_at = self.failures.get((key, card_id))
            recent = failed_at is not None and failed_at > cutoff
            return (recent, failed_at if recent else cutoff,
                    checked is not None, utc(checked) or cutoff, card_id)

        due = [row for row in rows if row[1] is None or utc(row[1]) < today]
        return [(card_id, external_id) for card_id, _, external_id in sorted(due, key=turn)]
