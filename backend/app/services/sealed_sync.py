"""Copy the published sealed product list and prices into the database, once per update.

Runs in its own thread beside the card price check, under the same setting. Each
group is saved in its own transaction, so a restart continues where it stopped,
and no transaction is open while the provider is contacted. The request count and
a lease are kept in the database, so the daily cap holds across restarts and only
one process downloads at a time. Only error types are logged.

A group that fails is remembered in its own row: how often in a row, and when it
is due again. Groups that have not failed always go first, so that failing ones
never stand in front of them.
"""

from collections.abc import Callable
from datetime import datetime, timedelta, timezone
import logging
from threading import Event, Thread
from typing import NamedTuple
from uuid import uuid4

from sqlalchemy import case, delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.cards.gateway import ProviderGateway
from app.cards.storage import utc
from app.cards.types import Deadline, ProviderBusy, ProviderResponseError
from app.models import (
    CardListPrice, CardSet, SealedExternalId, SealedPriceHistory, SealedPriceRecord, SealedProduct,
    SealedSync, Transaction,
)
from app.sealed.registry import configured_sealed_provider
from app.sealed.types import ProductList, SealedGroup, SealedPrice, product_type

START_SECONDS = 30  # After the card check has begun, and not on every quick restart.
ROUND_SECONDS = 3600
PAUSE_SECONDS = 0.25  # Between any two requests.
DAILY_REQUESTS = 1000
UPDATE_EVERY = timedelta(hours=24)  # The source publishes once a day.
LEASE = timedelta(minutes=5)
CALL_SECONDS = 30
FAILURES_IN_A_ROW = 3  # Ends the round; the next one starts with other groups.
LONGEST_BACKOFF = timedelta(hours=24)
CLOCK_SKEW = timedelta(days=1)
OLDEST_STAMP = datetime(2000, 1, 1, tzinfo=timezone.utc)
STOP_SECONDS = 2
CALLS_PER_MINUTE = 300
# Marks what was read with card prices. A group saved before is read once more.
FORMAT = "c:"
MAX_RESPONSE_BYTES = 10 * 1024 * 1024  # The largest group seen is under 2 MB.
logger = logging.getLogger(__name__)


def sealed_gateway() -> ProviderGateway:
    return ProviderGateway(
        calls_per_minute=CALLS_PER_MINUTE, max_response_bytes=MAX_RESPONSE_BYTES)


class _EndRound(Exception):
    """Stopping, the daily cap is reached or another process has taken over."""


class _Group(NamedTuple):
    published: str | None
    modified: str | None
    failures: int
    retry_at: datetime | None


def _refresh_date(group: SealedGroup, stamp: datetime) -> bool:
    """Some old groups are dated with whatever day the data was last refreshed."""
    return (group.released_on is not None
            and abs((group.released_on - stamp.date()).days) <= 1)


def _marked(modified: str) -> str:
    return (FORMAT + modified)[:40]


class SealedPriceSync:
    def __init__(
        self, open_session: Callable[[], Session], gateway: ProviderGateway,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        wait: Callable[[float], bool] | None = None,
    ) -> None:
        """``wait(seconds)`` pauses and returns True when the job should end."""
        self.open_session = open_session
        self.gateway = gateway
        self.clock = clock
        self.stopping = Event()
        self.wait = wait or self.stopping.wait
        self.owner = uuid4().hex
        self._thread: Thread | None = None

    def start(self) -> None:
        self._thread = Thread(target=self.run, name="sealed-prices", daemon=True)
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
                delay = self.run_round() or ROUND_SECONDS
            except Exception as error:  # The app carries on whatever goes wrong.
                logger.warning("Sealed price update failed: %s", type(error).__name__)

    # One round

    def run_round(self) -> float | None:
        """Returns the seconds to wait before the next round, if sooner than usual."""
        key, provider = configured_sealed_provider(self.gateway)
        published = self._published(key)
        # The next update cannot be out yet, so nothing is asked. A time well ahead of
        # the clock is not believed. Subtracting cannot overflow, unlike adding.
        if published and (-CLOCK_SKEW
                          <= self.clock() - datetime.fromisoformat(published) < UPDATE_EVERY):
            return
        if not self._take_lease(key):
            # Someone holds it, perhaps a process that was killed: look again when it ends.
            return self._lease_seconds(key)
        self._asked = False
        try:
            self._update(key, provider, published)
        except (_EndRound, ProviderBusy):
            pass  # What is left stays due.
        finally:
            self._release(key)

    def _update(self, key: str, provider, published: str | None) -> None:
        stamp = self._believable(self._request(key, provider.last_updated))
        newest = stamp.isoformat()
        if newest == published:
            return
        groups = self._request(key, provider.list_groups)
        if not groups:
            raise ProviderResponseError("No groups")
        done = self._done(key)
        now = self.clock()

        def failures(group):
            return done[group.external_id].failures if group.external_id in done else 0

        # Newest first, so that the first download shows current sets early.
        newest_first = sorted(groups, key=lambda g: (
            not _refresh_date(g, stamp) and g.released_on is not None,
            g.released_on or datetime.min.date(),
            int(g.external_id) if g.external_id.isdigit() else 0), reverse=True)
        # Then those that failed, the longest overdue first.
        order = sorted(newest_first, key=lambda g: (
            (True, done[g.external_id].retry_at or now) if failures(g) else (False, now)))
        tried = {group_id for group_id, row in done.items() if row.failures or row.published}
        waiting = in_a_row = 0
        try:
            for group in order:
                row = done.get(group.external_id)
                if row and row.published == newest and (row.modified or "").startswith(FORMAT):
                    continue
                if row and row.retry_at and row.retry_at > self.clock():
                    waiting += 1
                    continue
                try:
                    modified = row.modified if row else None
                    products = None if modified == _marked(group.modified) else self._request(
                        key, provider.list_products, group.external_id)
                    prices = self._request(key, provider.list_prices, group.external_id)
                    self._save_group(key, group, stamp, products, prices)
                except (_EndRound, ProviderBusy):
                    raise
                except Exception as error:
                    logger.warning("Sealed update of a group failed: %s", type(error).__name__)
                    self._record_failure(key, group.external_id)
                    tried.add(group.external_id)
                    waiting += 1
                    in_a_row += 1
                    if in_a_row >= FAILURES_IN_A_ROW:
                        return
                else:
                    tried.add(group.external_id)
                    in_a_row = 0
        finally:
            # The first download is over once every group has been tried.
            if all(group.external_id in tried for group in groups):
                self._mark(key, synced_at=self.clock())
        if not waiting:
            self._mark(key, published=newest, modified=FORMAT)

    def _believable(self, stamp: datetime) -> datetime:
        """An absurd update time counts as today's, so that updates carry on."""
        now = self.clock()
        if OLDEST_STAMP <= stamp <= now + CLOCK_SKEW:
            return stamp
        logger.warning("Sealed update time is not believable")
        return now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)

    def _request(self, key: str, call: Callable, *args):
        """Pause, count the request against today's cap, then make it."""
        if self.stopping.is_set() or (self._asked and self.wait(PAUSE_SECONDS)):
            raise _EndRound
        now = self.clock()
        today = now.astimezone(timezone.utc).date()
        same_day = SealedSync.request_day == today
        with self.open_session() as session, session.begin():
            counted = session.execute(
                update(SealedSync)
                .where(SealedSync.provider == key, SealedSync.group_id == "",
                       SealedSync.lease_owner == self.owner,
                       or_(SealedSync.request_day.is_(None), SealedSync.request_day != today,
                           SealedSync.request_count < DAILY_REQUESTS))
                .values(request_count=case((same_day, SealedSync.request_count + 1), else_=1),
                        request_day=today, lease_until=now + LEASE)
                .execution_options(synchronize_session=False)
            ).rowcount
        if not counted:
            raise _EndRound
        self._asked = True
        return call(*args, Deadline(CALL_SECONDS))

    # Database

    def _published(self, key: str) -> str | None:
        """The update saved in full; None too while card prices are still to be read."""
        with self.open_session() as session, session.begin():
            state = session.get(SealedSync, (key, ""))
            return state.published if state and state.modified == FORMAT else None

    def _take_lease(self, key: str) -> bool:
        try:
            with self.open_session() as session, session.begin():
                if session.get(SealedSync, (key, "")) is None:
                    session.add(SealedSync(provider=key, group_id=""))
        except IntegrityError:
            pass  # Another process added it.
        now = self.clock()
        with self.open_session() as session, session.begin():
            return bool(session.execute(
                update(SealedSync)
                .where(SealedSync.provider == key, SealedSync.group_id == "",
                       or_(SealedSync.lease_until.is_(None), SealedSync.lease_until <= now,
                           SealedSync.lease_owner == self.owner))
                .values(lease_owner=self.owner, lease_until=now + LEASE)
                .execution_options(synchronize_session=False)
            ).rowcount)

    def _release(self, key: str) -> None:
        with self.open_session() as session, session.begin():
            session.execute(
                update(SealedSync)
                .where(SealedSync.provider == key, SealedSync.group_id == "",
                       SealedSync.lease_owner == self.owner)
                .values(lease_owner=None, lease_until=None)
                .execution_options(synchronize_session=False))

    def _lease_seconds(self, key: str) -> float:
        with self.open_session() as session, session.begin():
            until = session.get(SealedSync, (key, "")).lease_until
        left = (utc(until) - self.clock()).total_seconds() if until else 0
        return min(max(left, 0) + START_SECONDS, ROUND_SECONDS)

    def _done(self, key: str) -> dict[str, _Group]:
        with self.open_session() as session, session.begin():
            return {row.group_id: _Group(
                row.published, row.modified, row.request_count,
                utc(row.lease_until) if row.lease_until else None,
            ) for row in session.scalars(
                select(SealedSync).where(SealedSync.provider == key, SealedSync.group_id != ""))}

    def _mark(self, key: str, **values) -> None:
        with self.open_session() as session, session.begin():
            session.execute(
                update(SealedSync)
                .where(SealedSync.provider == key, SealedSync.group_id == "")
                .values(**values)
                .execution_options(synchronize_session=False))

    def _record_failure(self, key: str, group_id: str) -> None:
        with self.open_session() as session, session.begin():
            state = session.get(SealedSync, (key, group_id))
            if state is None:
                state = SealedSync(provider=key, group_id=group_id, request_count=0)
                session.add(state)
            state.request_count += 1
            # At once after a first failure; then 2, 4, 8, 16 and at most 24 hours.
            hours = 2 ** (min(state.request_count, 6) - 1) if state.request_count > 1 else 0
            state.lease_until = self.clock() + min(timedelta(hours=hours), LONGEST_BACKOFF)

    def _save_group(self, key: str, group: SealedGroup, stamp: datetime,
                    products: ProductList | None, prices: dict[str, SealedPrice]) -> None:
        now = self.clock()
        with self.open_session() as session, session.begin():
            # Locks the source's row, so that two writers cannot interleave.
            if not session.execute(
                    update(SealedSync)
                    .where(SealedSync.provider == key, SealedSync.group_id == "",
                           SealedSync.lease_owner == self.owner)
                    .values(lease_until=now + LEASE)
                    .execution_options(synchronize_session=False)).rowcount:
                raise _EndRound
            listed = {info.external_id: info for info in products.sealed} if products else {}
            links = {link.external_id: link for link in session.scalars(
                select(SealedExternalId).where(
                    SealedExternalId.provider == key,
                    or_(SealedExternalId.group_id == group.external_id,
                        SealedExternalId.external_id.in_(list(listed)))))}
            ids = [link.sealed_product_id for link in links.values()]
            old: dict[str, list[SealedPriceRecord]] = {}
            for row in session.scalars(select(SealedPriceRecord).where(
                    SealedPriceRecord.sealed_product_id.in_(ids))):
                old.setdefault(row.sealed_product_id, []).append(row)
            listed_cards = {info.external_id: info for info in products.cards} if products else {}
            cards = {card.external_id: card for card in session.scalars(
                select(CardListPrice).where(
                    CardListPrice.provider == key,
                    or_(CardListPrice.group_id == group.external_id,
                        CardListPrice.external_id.in_(list(listed_cards)))))}
            # An empty answer is not believed when there is saved data it would remove.
            if products and not products.listed and (links or cards):
                raise ProviderResponseError("Empty product list")
            if not prices and (any(row.market is not None for rows in old.values() for row in rows)
                               or any(card.price is not None for card in cards.values())):
                raise ProviderResponseError("Empty price list")

            sets: dict[str, list[CardSet]] = {}
            for card_set in session.scalars(
                    select(CardSet).where(CardSet.name == group.set_name)):
                sets.setdefault(card_set.name, []).append(card_set)
            matched = sets.get(group.set_name, [])
            set_id = matched[0].id if len(matched) == 1 else None
            refreshed = _refresh_date(group, stamp)
            set_name = group.set_name if set_id else group.name

            known = {product.id: product for product in session.scalars(
                select(SealedProduct).where(SealedProduct.id.in_(ids)))}
            added = []
            for external_id, info in listed.items():
                link = links.get(external_id)
                if link is None:
                    product = SealedProduct(id=uuid4().hex, last_seen_at=now)
                    session.add(product)
                    known[product.id] = product
                    link = links[external_id] = SealedExternalId(
                        provider=key, external_id=external_id, sealed_product_id=product.id)
                    added.append(link)
                product = known[link.sealed_product_id]
                link.group_id = group.external_id
                product.name, product.type = info.name, product_type(info.name)
                product.image_url = info.image_url or product.image_url
                product.last_seen_at = now
            for link in links.values():
                product = known[link.sealed_product_id]
                product.set_id, product.set_name = set_id, set_name[:255]
                # A date that only says when the data was refreshed is not a release
                # date: what was saved before stays.
                if not refreshed:
                    product.released_on = group.released_on
            session.flush()  # Products must exist before their links and prices.
            session.add_all(added)

            current = []
            for external_id, link in links.items():
                product_id = link.sealed_product_id
                price = prices.get(external_id)
                # A product missing from a fresh list has no price any more.
                if products and external_id not in listed:
                    price = None
                if price:
                    current.append((product_id, price.source, price.currency, price))
                else:
                    current += [(product_id, row.source, row.currency, None)
                                for row in old.get(product_id, [])]
            product_ids = [link.sealed_product_id for link in links.values()]
            session.execute(delete(SealedPriceRecord).where(
                SealedPriceRecord.sealed_product_id.in_(product_ids))
                .execution_options(synchronize_session="fetch"))  # Forgets the old rows.
            records = [SealedPriceRecord(
                sealed_product_id=product_id, source=source, currency=currency,
                low=price.low if price else None, mid=price.mid if price else None,
                high=price.high if price else None, market=price.market if price else None,
                updated_at=stamp if price else None, saved_at=now,
            ) for product_id, source, currency, price in current]
            session.add_all(records)
            self._record_history(session, product_ids, records, now)

            self._save_cards(session, key, group, products, listed_cards, cards, prices, now)

            state = session.get(SealedSync, (key, group.external_id))
            if state is None:
                state = SealedSync(provider=key, group_id=group.external_id)
                session.add(state)
            state.published, state.synced_at = stamp.isoformat(), now
            if products:
                state.modified = _marked(group.modified)
            state.request_count, state.lease_until = 0, None  # No longer failing.

    def _save_cards(self, session: Session, key: str, group: SealedGroup,
                    products: ProductList | None, listed: dict, cards: dict,
                    prices: dict[str, SealedPrice], now: datetime) -> None:
        """The group's single cards. One gone from a fresh list is removed, price and all."""
        if products:
            for external_id, card in list(cards.items()):
                if external_id not in listed:
                    session.delete(card)
                    del cards[external_id]
            for external_id, info in listed.items():
                card = cards.get(external_id)
                if card is None:
                    card = cards[external_id] = CardListPrice(provider=key, external_id=external_id)
                    session.add(card)
                card.group_id, card.number, card.name = group.external_id, info.number, info.name
        for external_id, card in cards.items():
            price = prices.get(external_id)
            card.price = price.lowest_market if price else None
            card.several = bool(price and price.versions > 1)
            card.set_name = (group.card_set_name or group.set_name)[:255]
            card.saved_at = now

    def _record_history(self, session: Session, product_ids: list[str],
                        records: list[SealedPriceRecord], now: datetime) -> None:
        """One row per check for traded products; earlier rows are never changed.

        A source seen before but absent now gets a null, so its price is not carried forward.
        """
        history = SealedPriceHistory
        traded = set(session.scalars(select(Transaction.sealed_product_id).where(
            Transaction.sealed_product_id.in_(product_ids)).distinct()))
        seen: dict[str, set] = {}
        for product_id, source, currency in session.execute(
                select(history.sealed_product_id, history.source, history.currency)
                .where(history.sealed_product_id.in_(product_ids)).distinct()):
            seen.setdefault(product_id, set()).add((source, currency))
        found = {(r.sealed_product_id, r.source, r.currency): (r.market, r.updated_at)
                 for r in records if r.sealed_product_id in traded | seen.keys()}
        for product_id, keys in seen.items():
            for source, currency in keys:
                found.setdefault((product_id, source, currency), (None, None))
        session.add_all(history(
            sealed_product_id=product_id, source=source, currency=currency,
            market=market, updated_at=updated_at, saved_at=now,
        ) for (product_id, source, currency), (market, updated_at) in found.items())
