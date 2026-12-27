"""Sorted search: every match of the card search and the saved sealed list, in one order."""

import re
import unicodedata

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.cards.registry import display_name
from app.cards.service import MAX_MATCHES, CardService, CardsUnavailableError, Matches
from app.models import CardSet, CardSetExternalId
from app.services.card_prices import list_prices
from app.services.portfolio import PAGE_SIZE
from app.services.sealed import all_matches, first_download_complete

SORTS = ("price_desc", "price_asc", "name", "number")
_NUMBER = re.compile(r"(\D*)(\d*)(.*)", re.DOTALL)


def _fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text).casefold()
                   if not unicodedata.combining(c))


def number_order(number: str) -> tuple:
    """1, 2, 10, then lettered numbers such as TG01."""
    letters, digits, rest = _NUMBER.match(number.split("/")[0].strip().upper()).groups()
    return bool(letters) or not digits, letters, int(digits or 0), rest


def _ordered(sort: str, cards: list[tuple], products: list[dict]) -> list[tuple]:
    """(kind, item) pairs. ``cards`` holds (card, price, set order, ID)."""
    entries = []  # (price, name, number, -set order, ID, kind, item)
    for card, price, order, card_id in cards:
        entries.append((price[0] if price else None, _fold(card["name"]),
                        number_order(card["number"]), -order, card_id, "card", card))
    for position, product in enumerate(products):
        entries.append((product["market_price"], _fold(product["name"]), (True,), position,
                        product["id"], "product", product))
    if sort == "number":
        # Products have no number: after the cards, in their unsorted order.
        entries.sort(key=lambda e: (0, e[2], e[3], e[1], e[4]) if e[5] == "card"
                     else (1, (), e[3], "", e[4]))
    else:
        entries.sort(key=lambda e: (e[1], e[5], e[2], e[3], e[4]))
        if sort != "name":
            sign = 1 if sort == "price_asc" else -1
            # A stable sort: equal prices stay in name order, and no price comes last.
            entries.sort(key=lambda e: (e[0] is None, sign * e[0] if e[0] is not None else 0))
    return [(e[5], e[6]) for e in entries]


def _with_order(session: Session, service: CardService, found: Matches) -> list[tuple]:
    """Each card once, with its price, its set's age and a stable ID."""
    with session.begin():
        prices = list_prices(session, [
            (card["set_name"], card["number"], card["name"]) for card in found.cards])
        key = CardSet.id if found.saved else CardSetExternalId.external_id
        statement = select(key, CardSet.display_order)
        if not found.saved:
            statement = statement.join(CardSetExternalId, CardSetExternalId.set_id == CardSet.id
                                       ).where(CardSetExternalId.provider == service.key)
        orders = dict(session.execute(statement).all())
    cards, seen = [], set()
    for card, price in zip(found.cards, prices):
        card_id = card["id" if found.saved else "external_id"]
        if card_id not in seen:
            seen.add(card_id)
            set_key = card["set_id" if found.saved else "set_external_id"]
            cards.append((card, price, orders.get(set_key) or 0, card_id))
    return cards


def sorted_search(
    session: Session, service: CardService | None, *, sort: str, kind: str, text: str | None,
    set_id: str | None, rarity: str | None, card_type: str | None, pokemon_type: str | None,
    sealed_type: str | None, page: int,
) -> dict:
    """``service`` is None when cards are not asked for or cannot be.

    Raises ``CardsUnavailableError`` when nothing but cards was to be shown.
    """
    # As in the unsorted list: these filters describe cards only.
    with_sealed = kind == "sealed" or (
        kind == "all" and not (rarity or card_type or pokemon_type))
    found, cards, cards_failed = None, [], False
    if kind != "sealed":
        try:
            if service is None:
                raise CardsUnavailableError
            found = service.matches(
                text=text, set_id=set_id, rarity=rarity, card_type=card_type,
                pokemon_type=pokemon_type, needed=MAX_MATCHES)
            cards = _with_order(session, service, found)
        except CardsUnavailableError:
            if not with_sealed:
                raise
            cards_failed = True

    products, downloaded, sealed_failed = [], True, False
    if with_sealed:
        try:
            with session.begin():
                products = all_matches(session, q=text, set_id=set_id, type=sealed_type)
                downloaded = first_download_complete(session)
        except SQLAlchemyError:
            if kind == "sealed" or cards_failed:
                raise
            sealed_failed = True

    ordered = _ordered(sort, cards, products)
    size = service.page_size if service else PAGE_SIZE
    start = (page - 1) * size
    shown = ordered[start:start + size]
    # Only the cards on this page are saved.
    saved = iter(service.shown([item for kind_, item in shown if kind_ == "card"], found.saved)
                 if found else [])
    complete = found is None or (found.complete and not found.incomplete)
    return {
        "items": [{"card": next(saved)} if item_kind == "card" else {"product": item}
                  for item_kind, item in shown],
        "page": page, "page_size": size, "total": len(ordered),
        "card_total": len(cards) if complete and not cards_failed else None,
        "sealed_total": len(products),
        "stale": bool(found and found.stale), "incomplete": bool(found and found.incomplete),
        "more_sets": bool(found and found.more_sets),
        "first_download_complete": downloaded,
        "cards_failed": cards_failed, "sealed_failed": sealed_failed,
        "data_source": display_name(service.key) if service else None,
    }
