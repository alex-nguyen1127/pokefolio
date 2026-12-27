"""Card search, filter choices and details, using whichever provider is configured."""

from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from typing import NamedTuple
import unicodedata

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.flight import SingleFlight
from app.cards.provider import CardProvider
from app.cards.registry import display_name
from app.cards.set_names import match_sets
from app.cards.types import (
    CARD_TYPES, POKEMON_TYPES, CardSummary, Deadline, ProviderError, ProviderNotFound,
    ProviderResponseError, ProviderSet, ProviderUnavailable, SearchQuery, SetCatalog,
    ProviderBusy,
)
from app.models import (
    Card, CardExternalId, CardPriceRecord, CardSet, CardSetExternalId,
)
from app.services.card_prices import list_prices

REQUEST_SECONDS = 10
SEARCH_TTL = timedelta(hours=24)
CATALOG_TTL = timedelta(days=7)
CARD_TTL = timedelta(hours=24)
SERIES_RETRY_AFTER = timedelta(minutes=5)
SLOW_SET_RETRY_AFTER = timedelta(minutes=5)
TIME_SPENT = 0.01  # Seconds; with no more than this left, a request is out of time.
MAX_MATCHES = 50_000


class Matches(NamedTuple):
    """What one card search found, before paging."""

    cards: list[dict]  # The provider's summaries, or saved cards when ``saved``.
    saved: bool
    total: int | None  # None when it cannot be known without fetching every page.
    complete: bool  # False when later pages remain to be fetched.
    stale: bool
    incomplete: bool
    more_sets: bool


class CardNotFoundError(Exception):
    pass


class UnknownSetError(Exception):
    pass


class CardsUnavailableError(Exception):
    """The provider cannot be used and nothing is saved."""


def normalize_text(text: str | None) -> str | None:
    """Make equivalent searches identical: form, control characters, spacing, apostrophes."""
    text = unicodedata.normalize("NFC", text or "").replace("’", "'").replace("‘", "'")
    text = "".join(c if c.isprintable() else " " for c in text)
    return " ".join(text.split()) or None


class CardService:
    """One instance per request; ``session`` must be idle."""

    def __init__(
        self, session: Session, provider_key: str, provider: CardProvider,
        flights: SingleFlight, page_size: int,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self.session = session
        self.key = provider_key
        self.provider = provider
        self.flights = flights
        self.page_size = page_size
        self.clock = clock
        self.deadline = Deadline(REQUEST_SECONDS)

    def _read(self, key: str) -> tuple[object, bool] | None:
        return storage.read_cache(self.session, self.key, key, self.clock())

    def _write(self, key: str, content: object, ttl: timedelta) -> None:
        storage.write_cache(self.session, self.key, key, content, ttl, self.clock())

    def _cached(self, key: str, fetch: Callable[[], object]) -> tuple[object, bool]:
        """Return (content, stale) for weekly data; raise only if nothing is saved."""
        entry = self._read(key)
        if entry and entry[1]:
            return entry[0], False

        def load() -> object:
            current = self._read(key)
            if current and current[1]:
                return current[0]
            content = fetch()
            self._write(key, content, CATALOG_TTL)
            return content

        try:
            return self.flights.run((self.key, key), load, self.deadline.remaining()), False
        except ProviderError:
            if entry is None:
                raise
            return entry[0], True

    def _catalog(self) -> tuple[SetCatalog, bool]:
        def fetch() -> list:
            sets = self.provider.list_sets(self.deadline).sets
            storage.save_sets(self.session, self.key,
                              [(s.external_id, s.name, s.order) for s in sets])
            return [asdict(s) for s in sets]

        content, stale = self._cached("sets", fetch)
        return SetCatalog(tuple(ProviderSet(**item) for item in content)), stale

    # Search

    def search(self, *, text: str | None, set_id: str | None, rarity: str | None,
               card_type: str | None, pokemon_type: str | None, page: int) -> dict:
        matches = self.matches(
            text=text, set_id=set_id, rarity=rarity, card_type=card_type,
            pokemon_type=pokemon_type, needed=page * self.page_size + 1)
        start = (page - 1) * self.page_size
        return {
            "cards": self.shown(matches.cards[start:start + self.page_size], matches.saved),
            "page": page, "page_size": self.page_size, "total": matches.total,
            "has_more": len(matches.cards) > page * self.page_size or not matches.complete,
            "stale": matches.stale, "incomplete": matches.incomplete,
            "data_source": display_name(self.key),
        } | ({"more_sets": True} if matches.more_sets else {})

    def matches(self, *, text: str | None, set_id: str | None, rarity: str | None,
                card_type: str | None, pokemon_type: str | None, needed: int) -> Matches:
        """The matching cards in their order, at least ``needed`` of them where possible."""
        external_set = None
        if set_id:
            with self.session.begin():
                if self.session.get(CardSet, set_id) is None:
                    raise UnknownSetError
                external_set = self.session.scalar(select(CardSetExternalId.external_id).where(
                    CardSetExternalId.provider == self.key, CardSetExternalId.set_id == set_id))
        query = SearchQuery(text, external_set, rarity, card_type, pokemon_type)
        if set_id and external_set is None:
            return self._saved_matches(query, set_id)

        named = self._matches(query, needed)
        if named is None:
            return self._saved_matches(query, set_id)
        matches, stale, incomplete = named
        found = matches["cards"]
        complete = matches["next_cursor"] is None
        total = matches["total"]
        if total is None and complete:
            total = len(found)

        # After the cards named so come the cards of the sets named so.
        sets, more_sets = self._matching_sets(text, external_set)
        if sets:
            found, complete_sets, total_sets, stale_sets, failed = self._add_sets(
                matches, sets, query, needed)
            total = total_sets
            stale = stale or stale_sets
            incomplete = incomplete or failed > 0
            complete = complete and complete_sets
            if failed == len(sets) and not found:
                try:
                    return self._saved_matches(query, set_id)
                except CardsUnavailableError:
                    pass
        return Matches(found, False, total, complete, stale, incomplete, more_sets)

    def shown(self, cards: list[dict], saved: bool) -> list[dict]:
        """One page of ``matches`` as answered: saved, with app IDs and list prices."""
        if not saved:
            cards = self._save_page([CardSummary(**item) for item in cards])
        with self.session.begin():
            prices = list_prices(self.session, [
                (card["set_name"], card["number"], card["name"]) for card in cards])
        return [card if price is None else
                card | {"price": price[0]} | ({"price_from": True} if price[1] else {})
                for card, price in zip(cards, prices)]

    @staticmethod
    def _search_key(query: SearchQuery) -> str:
        identity = json.dumps([(query.text or "").casefold(), query.set_external_id,
                               query.rarity, query.card_type, query.pokemon_type])
        return "search:" + sha256(identity.encode()).hexdigest()

    def _matches(self, query: SearchQuery, needed: int) -> tuple[dict, bool, bool] | None:
        """(matches, stale, incomplete) from the cache or the provider, else None."""
        key = self._search_key(query)
        entry = self._read(key)
        if entry and entry[1] and self._covers(entry[0], needed):
            return entry[0], False, False
        try:
            return self.flights.run(
                (self.key, key), lambda: self._load_matches(key, query, needed),
                self.deadline.remaining()), False, False
        except ProviderError:
            entry = self._read(key)
            if entry is None:
                return None
            matches, fresh = entry
            return matches, not fresh, not self._covers(matches, needed)

    def _matching_sets(self, text: str | None, chosen: str | None) -> tuple[list[str], bool]:
        """Matched in the saved catalogue only; a set search never asks for the set list."""
        entry = self._read("sets") if text else None
        if entry is None:
            return [], False
        with self.session.begin():
            series = dict(self.session.execute(
                select(CardSetExternalId.external_id, CardSet.series)
                .join(CardSet, CardSet.id == CardSetExternalId.set_id)
                .where(CardSetExternalId.provider == self.key)
            ).all())
        return match_sets(text, [
            (item["external_id"], item["name"], item["order"], series.get(item["external_id"]))
            for item in entry[0] if chosen is None or item["external_id"] == chosen])

    def _add_sets(self, named: dict, sets: list[str], query: SearchQuery,
                  needed: int) -> tuple[list[dict], bool, int | None, bool, int]:
        """Append each set's cards to the name matches, each card once.

        A set is searched exactly as by the set filter, so both share one saved answer.
        Returns (cards, complete, total, stale, number of sets that failed). The total
        is None when it cannot be known without fetching every page.
        """
        cards = list(named["cards"])
        if named["next_cursor"] is not None:
            # The page is still within the name matches: no set is asked yet.
            return cards, False, None, False, 0
        parts = self._set_parts(cards, sets, query, needed)
        seen = {card["external_id"] for card in cards}
        total: int | None = len(cards)
        complete, stale, failed = True, False, 0
        for external_id in sets:
            part = parts[external_id]
            if part is None:
                failed += 1
                continue
            matches, part_stale, part_incomplete = part
            stale = stale or part_stale
            failed += part_incomplete
            fresh = [card for card in matches["cards"] if card["external_id"] not in seen]
            seen.update(card["external_id"] for card in fresh)
            # Nothing may follow a set whose later cards are still to come.
            if complete:
                cards.extend(fresh)
            whole = matches["next_cursor"] is None
            if total is not None:
                if whole:
                    total += len(fresh)
                elif matches["total"] is not None and not named["cards"]:
                    total += matches["total"]
                else:
                    total = None
            if not whole and not part_incomplete:
                complete = False
        return cards, complete, total, stale, failed

    def _set_parts(self, named: list[dict], sets: list[str], query: SearchQuery,
                   needed: int) -> dict[str, tuple[dict, bool, bool] | None]:
        """Ask for each set; one that lately ran out of time is asked after the others.

        Only the order of asking changes. A set saved already costs no time wherever
        it comes.
        """
        searches = {external_id: SearchQuery(
            None, external_id, query.rarity, query.card_type, query.pokemon_type)
            for external_id in sets}
        markers = {external_id: "missing:" + self._search_key(search)
                   for external_id, search in searches.items()}
        slow = set()
        for external_id, marker in markers.items():
            entry = self._read(marker)
            if entry and entry[1]:
                slow.add(external_id)
        parts = {}

        def wanted(external_id: str) -> int:
            # Only what the sets ranked before this one have not already covered.
            seen = {card["external_id"] for card in named}
            missing = needed
            for earlier in sets[:sets.index(external_id)]:
                if parts.get(earlier) is None:
                    continue
                matches, _, incomplete = parts[earlier]
                fresh = {card["external_id"] for card in matches["cards"]} - seen
                seen |= fresh
                missing -= len(fresh)
                if matches["next_cursor"] is not None and not incomplete:
                    return 1
            return max(1, missing)

        for external_id in sorted(sets, key=slow.__contains__):
            # With no time left the set is not asked, so it cannot run out of it.
            had_time = self.deadline.remaining() > TIME_SPENT
            part = parts[external_id] = self._matches(searches[external_id], wanted(external_id))
            loaded = part is not None and not part[1] and not part[2]
            if loaded and external_id in slow:
                self._write(markers[external_id], True, timedelta(0))
            elif not loaded and had_time and self.deadline.remaining() <= TIME_SPENT:
                self._write(markers[external_id], True, SLOW_SET_RETRY_AFTER)
        return parts

    @staticmethod
    def _covers(matches: dict, needed: int) -> bool:
        return matches["next_cursor"] is None or len(matches["cards"]) >= needed

    def _load_matches(self, key: str, query: SearchQuery, needed: int) -> dict:
        """Fetch provider pages until the requested page is covered."""
        entry = self._read(key)
        if entry and entry[1] and self._covers(entry[0], needed):
            return entry[0]
        # Later pages keep the first page's expiry; they never extend it.
        matches = entry[0] if entry and entry[1] else {
            "cards": [], "total": None, "next_cursor": None,
            "expires": (self.clock() + SEARCH_TTL).isoformat()}

        def keep() -> None:
            self._write(key, matches, datetime.fromisoformat(matches["expires"]) - self.clock())

        cursor = matches["next_cursor"]
        catalog = self._catalog()[0]
        fetched = False
        try:
            while True:
                result = self.provider.search(query, catalog, cursor, self.deadline)
                fetched = True
                matches["cards"].extend(asdict(card) for card in result.cards)
                if result.next_cursor is not None and (
                        result.next_cursor == cursor or len(matches["cards"]) > MAX_MATCHES):
                    raise ProviderResponseError("Paging does not end")
                cursor = matches["next_cursor"] = result.next_cursor
                matches["total"] = result.total
                if self._covers(matches, needed):
                    break
        except ProviderError:
            # Keep pages already received, without replacing an older complete list.
            if fetched and (entry is None or entry[1]):
                keep()
            raise
        keep()
        return matches

    def _save_page(self, cards: list[CardSummary]) -> list[dict]:
        """Save only the cards being viewed and return them with app IDs."""
        set_ids = storage.save_sets(
            self.session, self.key,
            {(c.set_external_id, c.set_name, None) for c in cards}) if cards else {}
        items = []
        for card in cards:
            set_id = set_ids[card.set_external_id]
            card_id = storage.save_card(self.session, self.key, card, set_id)
            with self.session.begin():
                items.append(storage.card_item(self.session.get(Card, card_id)))
        return items

    def _saved_matches(self, query: SearchQuery, set_id: str | None) -> Matches:
        matches, more_sets = storage.search_saved(self.session, query, set_id)
        if not matches:
            raise CardsUnavailableError
        return Matches(matches, True, len(matches), True, False, True, more_sets)

    # Filter choices

    def sets(self) -> dict:
        try:
            catalog, stale = self._catalog()
        except ProviderError:
            raise CardsUnavailableError from None

        def fetch() -> dict:
            # Listing series can take many calls, so do not repeat a failure at once.
            failed = self._read("missing:series")
            if failed and failed[1]:
                raise ProviderUnavailable("Series recently failed")
            try:
                series = self.provider.list_series(self.deadline)
            except ProviderError:
                self._write("missing:series", True, SERIES_RETRY_AFTER)
                raise
            storage.save_series(self.session, self.key, series)
            return series

        incomplete = False
        try:
            series_stale = self._cached("series", fetch)[1]
            stale = stale or series_stale
        except ProviderError:
            incomplete = True

        with self.session.begin():
            rows = dict(self.session.execute(
                select(CardSetExternalId.external_id, CardSet)
                .join(CardSet, CardSet.id == CardSetExternalId.set_id)
                .where(CardSetExternalId.provider == self.key)
            ).all())
            items = [
                {"id": rows[s.external_id].id, "name": rows[s.external_id].name,
                 "series": rows[s.external_id].series}
                for s in sorted(catalog.sets, key=lambda s: -s.order) if s.external_id in rows
            ]
        return {"sets": items, "stale": stale, "incomplete": incomplete}

    def filters(self) -> dict:
        incomplete = False
        try:
            rarities, stale = self._cached(
                "filters", lambda: list(self.provider.list_filters(self.deadline).rarities))
        except ProviderError:
            with self.session.begin():
                rarities = sorted(self.session.scalars(
                    select(Card.rarity).where(Card.rarity.is_not(None)).distinct()),
                    key=str.casefold)
            if not rarities:
                raise CardsUnavailableError from None
            stale, incomplete = False, True
        return {
            "rarities": rarities, "categories": list(CARD_TYPES), "types": list(POKEMON_TYPES),
            "stale": stale, "incomplete": incomplete,
        }

    # Card details

    def _is_current(self, card_id: str, since: datetime | None = None) -> bool:
        """Checked within ``CARD_TTL``, or at or after ``since`` when one is given."""
        with self.session.begin():
            checked = storage.utc(self.session.get(Card, card_id).checked_at)
        if checked is None:
            return False
        return checked >= since if since else self.clock() - checked < CARD_TTL

    def refresh_due(self, card_id: str, external_id: str, since: datetime) -> None:
        """Refresh a linked card not checked since ``since``, however recently that was.

        Raises ``ProviderError`` when the card could not be refreshed.
        """
        if not self._is_current(card_id, since):
            self.flights.run(
                (self.key, "card", card_id),
                lambda: self._refresh(card_id, external_id, since), self.deadline.remaining())

    def card(self, card_id: str) -> dict:
        # Set when the provider could not be asked, which says nothing about this card.
        self.busy = False
        with self.session.begin():
            if self.session.get(Card, card_id) is None:
                raise CardNotFoundError
            external_id = self.session.scalar(select(CardExternalId.external_id).where(
                CardExternalId.provider == self.key, CardExternalId.card_id == card_id))
        # A card not linked to this provider only ever shows its saved data.
        stale = external_id is None
        if external_id is not None and not self._is_current(card_id):
            try:
                self.flights.run(
                    (self.key, "card", card_id), lambda: self._refresh(card_id, external_id),
                    self.deadline.remaining())
            except ProviderBusy:
                stale = self.busy = True
            except ProviderError:
                stale = True
        return self._detail(card_id, stale)

    def _refresh(self, card_id: str, external_id: str, since: datetime | None = None) -> None:
        if self._is_current(card_id, since):
            return
        # Remember a missing card for a day instead of asking again on every open.
        missing = self._read(f"missing:{card_id}")
        if missing and missing[1]:
            raise ProviderNotFound
        try:
            detail = self.provider.get_card(external_id, self.deadline)
        except ProviderNotFound:
            self._write(f"missing:{card_id}", True, CARD_TTL)
            raise
        summary = detail.summary
        if summary.external_id != external_id:
            raise ProviderResponseError("A different card was returned")
        set_id = storage.save_sets(
            self.session, self.key,
            [(summary.set_external_id, summary.set_name, None)])[summary.set_external_id]
        storage.save_detail(self.session, self.key, card_id, detail, set_id, self.clock())

    def _detail(self, card_id: str, stale: bool) -> dict:
        with self.session.begin():
            card = self.session.get(Card, card_id, populate_existing=True)
            prices = self.session.scalars(
                select(CardPriceRecord).where(CardPriceRecord.card_id == card_id)
                .order_by(CardPriceRecord.source, CardPriceRecord.currency,
                          CardPriceRecord.printing)
            ).all()
            source = card.checked_provider or self.session.scalar(
                select(CardExternalId.provider).where(
                    CardExternalId.card_id == card_id, CardExternalId.provider == self.key))
            return storage.card_item(card) | {
                "image_large_url": card.image_large_url,
                "card_type": card.card_type,
                "types": card.pokemon_types.strip("|").split("|") if card.pokemon_types else [],
                "rarity": card.rarity, "hp": card.hp, "artist": card.artist,
                "prices": [{
                    "source": p.source, "currency": p.currency, "printing": p.printing,
                    "low": p.low, "mid": p.mid, "high": p.high, "market": p.market,
                    "updated_at": storage.utc(p.updated_at),
                } for p in prices],
                "last_checked_at": storage.utc(card.checked_at),
                "data_source": display_name(source) if source else None,
                "stale": stale,
            }
