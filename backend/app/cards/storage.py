"""Database reads and writes for card data. Each function owns a short transaction.

Callers must supply an idle session; no transaction survives a call, so none is
ever open while a provider is contacted.
"""

from collections.abc import Callable, Iterable
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import TypeVar
from uuid import uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.cards.set_names import match_sets
from app.cards.types import CardDetail, CardSummary, SearchQuery
from app.models import (
    Card, CardApiCache, CardExternalId, CardPriceHistory, CardPriceRecord, CardSet,
    CardSetExternalId,
)

MAX_SEARCH_ENTRIES = 200
MAX_SEARCH_CHARACTERS = 50_000_000
# Entries with these prefixes are removed once expired; others are kept to serve stale.
EXPIRING_PREFIXES = ("search:", "missing:")

Result = TypeVar("Result")
logger = logging.getLogger(__name__)


def utc(value: datetime | None) -> datetime | None:
    """SQLite returns naive values; everything stored is UTC."""
    return value if value is None or value.tzinfo else value.replace(tzinfo=timezone.utc)


def _write(session: Session, work: Callable[[], Result]) -> Result:
    """Commit ``work``; if another writer inserted the same key first, try again."""
    for attempt in range(5):
        try:
            with session.begin():
                return work()
        except IntegrityError:
            if attempt == 4:
                raise


def read_cache(session: Session, provider: str, key: str, now: datetime) -> tuple[object, bool] | None:
    """Return (content, is_fresh), including expired entries not yet removed."""
    with session.begin():
        row = session.get(CardApiCache, (provider, key))
        if row is None:
            return None
        return json.loads(row.content), utc(row.expires_at) > now


def write_cache(session: Session, provider: str, key: str, content: object,
                ttl: timedelta, now: datetime) -> None:
    """Save one entry. Failure is logged, not raised: the caller already has the content."""
    insert = {"postgresql": postgresql, "sqlite": sqlite}[session.get_bind().dialect.name].insert
    values = {"content": json.dumps(content), "expires_at": now + ttl}
    # One statement, so another writer cannot remove the row between a read and an update.
    statement = insert(CardApiCache).values(provider=provider, key=key, **values)
    statement = statement.on_conflict_do_update(
        index_elements=[CardApiCache.provider, CardApiCache.key], set_=values)
    try:
        _write(session, lambda: session.execute(statement))
        # Separately, so no writer holds its own row while removing others (deadlock).
        if key.startswith(EXPIRING_PREFIXES):
            _write(session, lambda: _trim_cache(session, provider, key, now))
    except SQLAlchemyError as error:
        logger.warning("Card cache write failed: %s", type(error).__name__)


def _trim_cache(session: Session, provider: str, keep: str, now: datetime) -> None:
    for prefix in EXPIRING_PREFIXES:
        session.execute(delete(CardApiCache).where(
            CardApiCache.key.startswith(prefix), CardApiCache.expires_at <= now,
            CardApiCache.key != keep,
        ))
    rows = session.execute(
        select(CardApiCache.provider, CardApiCache.key, func.length(CardApiCache.content))
        .where(CardApiCache.key.startswith("search:"))
        .order_by(CardApiCache.expires_at.desc())
    ).all()
    kept = characters = 0
    for row_provider, key, length in rows:
        kept += 1
        characters += length
        if (kept > MAX_SEARCH_ENTRIES or characters > MAX_SEARCH_CHARACTERS) and (
                (row_provider, key) != (provider, keep)):
            session.execute(delete(CardApiCache).where(
                CardApiCache.provider == row_provider, CardApiCache.key == key))


def save_sets(session: Session, provider: str,
              sets: Iterable[tuple[str, str, int | None]]) -> dict[str, str]:
    """Update or insert (external ID, name, order) and return app IDs by external ID."""
    wanted = {external_id: (name, order) for external_id, name, order in sets}

    def work() -> dict[str, str]:
        known = dict(session.execute(
            select(CardSetExternalId.external_id, CardSet)
            .join(CardSet, CardSet.id == CardSetExternalId.set_id)
            .where(CardSetExternalId.provider == provider)
        ).all())
        ids, links = {}, []
        for external_id in sorted(wanted):
            name, order = wanted[external_id]
            row = known.get(external_id)
            if row is None:
                row = CardSet(id=uuid4().hex, name=name)
                session.add(row)
                links.append(CardSetExternalId(
                    provider=provider, external_id=external_id, set_id=row.id))
            row.name = name
            if order is not None:
                row.display_order = order
            ids[external_id] = row.id
        session.flush()  # Sets must exist before their links.
        session.add_all(links)
        return ids

    return _write(session, work)


def save_series(session: Session, provider: str, series: dict[str, str]) -> None:
    def work() -> None:
        rows = session.execute(
            select(CardSetExternalId.external_id, CardSet)
            .join(CardSet, CardSet.id == CardSetExternalId.set_id)
            .where(CardSetExternalId.provider == provider)
        ).all()
        for external_id, row in rows:
            if external_id in series:
                row.series = series[external_id]

    _write(session, work)


def _apply_summary(card: Card, summary: CardSummary, set_id: str) -> None:
    card.name = summary.name
    card.card_number = summary.number
    card.set_name = summary.set_name
    card.set_id = set_id
    # A provider that omits an image does not erase the saved one.
    card.image_url = summary.image_url or card.image_url
    card.image_large_url = summary.image_large_url or card.image_large_url


def save_card(session: Session, provider: str, summary: CardSummary, set_id: str) -> str:
    """Update or insert one card; simultaneous first saves produce one card."""
    def work() -> str:
        link = session.get(CardExternalId, (provider, summary.external_id))
        if link is not None:
            card = session.get(Card, link.card_id)
            _apply_summary(card, summary, set_id)
            return card.id
        card = Card(id=uuid4().hex)
        _apply_summary(card, summary, set_id)
        session.add(card)
        session.flush()
        # Losing a race fails here, rolling back this card too.
        session.add(CardExternalId(
            provider=provider, external_id=summary.external_id, card_id=card.id))
        session.flush()
        return card.id

    return _write(session, work)


def save_detail(session: Session, provider: str, card_id: str, detail: CardDetail,
                set_id: str, now: datetime) -> None:
    def work() -> None:
        # Lock the card before anything else, so two saves of one card take turns
        # instead of deadlocking on its prices. NO KEY UPDATE lets trades of it go on.
        card = session.get(Card, card_id, with_for_update={"key_share": True})
        _apply_summary(card, detail.summary, set_id)
        card.card_type = detail.card_type
        card.pokemon_types = f"|{'|'.join(detail.pokemon_types)}|" if detail.pokemon_types else None
        card.rarity = detail.rarity
        card.hp = detail.hp
        card.artist = detail.artist
        card.checked_at = now
        card.checked_provider = provider
        session.execute(delete(CardPriceRecord).where(CardPriceRecord.card_id == card_id))
        session.add_all(CardPriceRecord(card_id=card_id, **vars(price)) for price in detail.prices)
        _record_history(session, card_id, detail, now)

    _write(session, work)


def _record_history(session: Session, card_id: str, detail: CardDetail, now: datetime) -> None:
    """Add this check's market prices; earlier rows are never changed or removed.

    A printing seen before but absent now gets a null, so its old price is not carried forward.
    """
    found = {(price.source, price.currency, price.printing): (price.market, price.updated_at)
             for price in detail.prices}
    for key in session.execute(
            select(CardPriceHistory.source, CardPriceHistory.currency, CardPriceHistory.printing)
            .where(CardPriceHistory.card_id == card_id).distinct()):
        found.setdefault(tuple(key), (None, None))
    session.add_all(CardPriceHistory(
        card_id=card_id, source=source, currency=currency, printing=printing,
        market=market, updated_at=updated_at, saved_at=now,
    ) for (source, currency, printing), (market, updated_at) in found.items())


def _fold(expression):
    return func.replace(func.replace(func.lower(expression), "’", "'"), "é", "e")


def search_saved(session: Session, query: SearchQuery,
                 set_id: str | None) -> tuple[list[dict], bool]:
    """Search saved cards when the provider cannot; newest sets first.

    Cards whose name matches come first, then those of sets whose name matches, as
    with the provider. The second value says that more sets matched than are used.
    """
    statement = select(Card, CardSet.display_order).outerjoin(CardSet, CardSet.id == Card.set_id)
    if set_id:
        statement = statement.where(Card.set_id == set_id)
    if query.rarity:
        statement = statement.where(Card.rarity == query.rarity)
    if query.card_type:
        statement = statement.where(Card.card_type == query.card_type)
    if query.pokemon_type:
        statement = statement.where(Card.pokemon_types.contains(f"|{query.pokemon_type}|"))
    named = statement
    if query.text:
        needle = query.text.lower().replace("é", "e")
        named = statement.where(_fold(Card.name).contains(needle, autoescape=True))

    def number(row: tuple) -> tuple:
        return len(row[1]["number"]), row[1]["number"], row[1]["id"]

    with session.begin():
        rows = [(order, card_item(card)) for card, order in session.execute(named)]
        rows.sort(key=lambda row: (row[0] is None, -(row[0] or 0), *number(row)))
        items = [item for _, item in rows]
        sets, more = [], False
        if query.text:
            known = select(CardSet.id, CardSet.name, CardSet.display_order, CardSet.series)
            if set_id:
                known = known.where(CardSet.id == set_id)
            # Only sets with a saved card count towards the limit.
            known = known.where(CardSet.id.in_(statement.with_only_columns(Card.set_id)))
            sets, more = match_sets(query.text, [
                (key, name, order or 0, series)
                for key, name, order, series in session.execute(known)])
        if sets:
            found = [(sets.index(card.set_id), card_item(card)) for card, _ in session.execute(
                statement.where(Card.set_id.in_(sets)))]
            seen = {item["id"] for item in items}
            items += [item for _, item in sorted(found, key=lambda row: (row[0], *number(row)))
                      if item["id"] not in seen]
    return items, more


def card_item(card: Card) -> dict:
    return {
        "id": card.id, "name": card.name, "number": card.card_number,
        "set_id": card.set_id, "set_name": card.set_name, "image_url": card.image_url,
    }
