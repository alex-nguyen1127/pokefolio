"""Calculate current holdings from a user's card and sealed product transactions."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Context, Decimal, localcontext
from typing import TypedDict
from uuid import UUID

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.cards.service import CARD_TTL, CardService, normalize_text
from app.cards.storage import utc
from app.models import (
    Card, CardExternalId, CardPriceRecord, SealedPriceRecord, SealedProduct, Transaction,
)

PAGE_SIZE = 24
REFRESH_LIMIT = 20
# Far more digits than any realistic total needs, so nothing is rounded early.
PRECISION = Context(prec=60)
ZERO = Decimal(0)
CURRENCY = "USD"


class CardNotHeldError(Exception):
    pass


class Holding(TypedDict):
    card_id: str
    quantity_owned: int


def net_quantity_column():
    """Copies still owned across a group of transactions."""
    return func.sum(
        case(
            (Transaction.type == "BUY", Transaction.quantity),
            (Transaction.type.in_(("SELL", "OPEN")), -Transaction.quantity),
            else_=0,
        )
    )


def get_user_holdings(session: Session, user_id: UUID) -> list[Holding]:
    """Return positive net quantities per card, ordered by card ID."""
    net_quantity = net_quantity_column()
    statement = (
        select(Transaction.card_id, net_quantity.label("quantity_owned"))
        .where(Transaction.user_id == user_id, Transaction.card_id.is_not(None))
        .group_by(Transaction.card_id)
        .having(net_quantity > 0)
        .order_by(Transaction.card_id)
    )
    return [
        {"card_id": row.card_id, "quantity_owned": row.quantity_owned}
        for row in session.execute(statement)
    ]


# Replaying transactions


def replay_order(item: Transaction) -> tuple:
    """Trade date, then entry order; BUY first and then ID only break exact ties."""
    return item.traded_on, utc(item.created_at), item.type != "BUY", item.id


def never_negative(transactions: Iterable[Transaction]) -> bool:
    """Whether one holding never has more copies sold or opened than owned."""
    quantity = 0
    for item in sorted(transactions, key=replay_order):
        quantity += item.quantity if item.type == "BUY" else -item.quantity
        if quantity < 0:
            return False
    return True


@dataclass(frozen=True)
class Position:
    """Unrounded numbers for one card and printing, using average cost."""

    quantity: int
    cost: Decimal
    realized: Decimal
    opened: Decimal = ZERO  # Cost removed by openings, already taken off ``realized``.


def apply_transaction(held: Position, item: Transaction) -> Position:
    """The position after one more transaction, taken in replay order."""
    with localcontext(PRECISION):
        quantity, cost, realized, opened = held.quantity, held.cost, held.realized, held.opened
        if item.type == "BUY":
            quantity += item.quantity
            cost += item.quantity * item.price_per_unit
        else:
            removed = cost * item.quantity / quantity
            if item.type == "OPEN":  # Spent, not sold: there are no proceeds.
                opened += removed
                realized -= removed
            else:
                realized += item.quantity * item.price_per_unit - removed
            quantity -= item.quantity
            cost = cost - removed if quantity else ZERO
        return Position(quantity, cost, realized, opened)


def position(transactions: Iterable[Transaction]) -> Position:
    held = Position(0, ZERO, ZERO)
    for item in sorted(transactions, key=replay_order):
        held = apply_transaction(held, item)
    return held


def valuation(held: Position, market: Decimal | None) -> tuple[Decimal | None, Decimal | None]:
    """Unrounded value and unrealized profit; None when owned copies have no price."""
    if not held.quantity:
        return ZERO, ZERO
    if market is None:
        return None, None
    with localcontext(PRECISION):
        value = held.quantity * market
        return value, value - held.cost


def money(value: Decimal | None) -> Decimal | None:
    """Round to cents for output only."""
    if value is None:
        return None
    with localcontext(PRECISION):
        # First drop division noise, so that an exact half cent still rounds up.
        exact = value.quantize(Decimal("1e-20"), ROUND_HALF_UP)
        return exact.quantize(Decimal("0.01"), ROUND_HALF_UP) + ZERO  # No "-0.00".


# Views


def card_fields(card: Card) -> dict:
    return {
        "card_id": card.id, "card_name": card.name, "card_number": card.card_number,
        "set_id": card.set_id, "set_name": card.set_name, "image_url": card.image_url,
    }


def history_item(item: Transaction, card: Card) -> dict:
    return {
        "id": item.id, "user_id": item.user_id, "card_id": item.card_id, "type": item.type,
        "quantity": item.quantity, "price_per_unit": item.price_per_unit,
        "transacted_at": item.transacted_at, "created_at": item.created_at,
        "printing": item.printing, "traded_on": item.traded_on,
        "card_name": card.name, "set_name": card.set_name,
        "card_number": card.card_number, "image_url": card.image_url,
    }


def item_fields(thing: Card | SealedProduct) -> dict:
    """What identifies a card or a sealed product in a combined list.

    A sealed product uses the card name fields, so lists sort and search alike,
    but never a card ID.
    """
    if isinstance(thing, SealedProduct):
        return {
            "kind": "sealed", "card_id": None, "sealed_product_id": thing.id,
            "product_type": thing.type, "card_name": thing.name, "card_number": "",
            "set_id": thing.set_id, "set_name": thing.set_name, "image_url": thing.image_url,
        }
    return card_fields(thing) | {"kind": "card", "sealed_product_id": None, "product_type": None}


def ledger_item(item: Transaction, thing: Card | SealedProduct) -> dict:
    """A transaction in a combined list."""
    fields = item_fields(thing)
    del fields["set_id"]
    return {name: getattr(item, name) for name in (
        "id", "user_id", "type", "quantity", "price_per_unit", "transacted_at", "created_at",
        "printing", "traded_on", "opened_from")} | fields


HISTORY_ORDER = (
    Transaction.traded_on.desc(), Transaction.created_at.desc(), Transaction.id.desc(),
)


def holding_key(item: Transaction, thing: Card | SealedProduct) -> tuple[str, str, str | None]:
    """One holding: a card in one printing, or one sealed product."""
    if isinstance(thing, SealedProduct):
        return "sealed", thing.id, None
    return "card", thing.id, item.printing


def load_positions(
    session: Session, user_id: UUID, card_id: str | None = None, *,
    kind: str = "all", product_id: str | None = None,
) -> tuple[list, dict]:
    """(transaction, card or product) rows and the price used per holding.

    ``kind`` is "card", "sealed" or "all". Two queries per kind.
    """
    rows: list = []
    prices: dict = {}
    if kind in ("card", "all"):
        owned = [Transaction.user_id == user_id]
        if card_id is not None:
            owned.append(Transaction.card_id == card_id)
        rows += session.execute(
            select(Transaction, Card).join(Card, Card.id == Transaction.card_id)
            .where(*owned).order_by(*HISTORY_ORDER)
        ).all()
        for price in session.scalars(
            select(CardPriceRecord)
            .where(CardPriceRecord.card_id.in_(select(Transaction.card_id).where(*owned)),
                   CardPriceRecord.currency == CURRENCY,
                   CardPriceRecord.market.is_not(None))
            .order_by(CardPriceRecord.source)
        ):
            prices.setdefault(("card", price.card_id, price.printing), price)
    if kind in ("sealed", "all"):
        owned = [Transaction.user_id == user_id]
        if product_id is not None:
            owned.append(Transaction.sealed_product_id == product_id)
        rows += session.execute(
            select(Transaction, SealedProduct)
            .join(SealedProduct, SealedProduct.id == Transaction.sealed_product_id)
            .where(*owned).order_by(*HISTORY_ORDER)
        ).all()
        for price in session.scalars(
            select(SealedPriceRecord)
            .where(SealedPriceRecord.sealed_product_id.in_(
                       select(Transaction.sealed_product_id).where(*owned)),
                   SealedPriceRecord.currency == CURRENCY,
                   SealedPriceRecord.market.is_not(None))
            .order_by(SealedPriceRecord.source)
        ):
            prices.setdefault(("sealed", price.sealed_product_id, None), price)
    return rows, prices


def build_positions(rows: list, prices: dict) -> list[dict]:
    """Every holding the user has traded, unrounded."""
    groups: dict[tuple, list] = {}
    for item, thing in rows:
        groups.setdefault(holding_key(item, thing), []).append((item, thing))

    result = []
    with localcontext(PRECISION):
        for key, pairs in groups.items():
            kind, _, printing = key
            thing = pairs[0][1]
            numbers = position(item for item, _ in pairs)
            price = prices.get(key)
            value, unrealized = valuation(numbers, price.market if price else None)
            if kind == "card":
                checked, describe = thing.checked_at, history_item
            else:
                checked, describe = price.saved_at if price else thing.last_seen_at, ledger_item
            result.append(item_fields(thing) | {
                "printing": printing, "quantity": numbers.quantity,
                "average_cost": numbers.cost / numbers.quantity if numbers.quantity else None,
                "cost": numbers.cost, "realized_profit": numbers.realized,
                "opened_cost": numbers.opened,
                "sales_profit": numbers.realized + numbers.opened,
                "market_price": price.market if price else None,
                "value": value, "unrealized_profit": unrealized,
                "price_updated_at": utc(price.updated_at) if price else None,
                "last_checked_at": utc(checked),
                "last_traded_on": max(item.traded_on for item, _ in pairs),
                "transactions": [describe(item, thing) for item, thing in pairs],
            })
    return result


def _positions(session: Session, user_id: UUID, card_id: str | None = None,
               kind: str = "all") -> list[dict]:
    return build_positions(*load_positions(session, user_id, card_id, kind=kind))


MONEY_FIELDS = ("average_cost", "cost", "realized_profit", "opened_cost", "sales_profit",
                "market_price", "value", "unrealized_profit")


def rounded(held: dict) -> dict:
    result = held | {field: money(held[field]) for field in MONEY_FIELDS}
    if result["unrealized_profit"] is not None and held["quantity"]:
        # From the rounded amounts, so that value - cost matches on the page.
        result["unrealized_profit"] = result["value"] - result["cost"]
    return result


def identity(item: dict) -> tuple:
    """A stable order for holdings that otherwise tie."""
    return (item["card_name"].casefold(), item["card_id"] or item["sealed_product_id"],
            item["printing"] or "", item["kind"])


def set_key(held: dict) -> str:
    """Cards saved before sets had IDs are filtered by their set name."""
    return held["set_id"] or "name:" + held["set_name"]


def _fold(text: str) -> str:
    return text.lower().replace("’", "'").replace("é", "e")


SORTS = {
    "value": lambda held: held["value"],
    "profit": lambda held: held["unrealized_profit"],
    "name": lambda held: held["card_name"].casefold(),
    "quantity": lambda held: held["quantity"],
    "date": lambda held: held["last_traded_on"],
}


def portfolio_totals(everything: list[dict]) -> dict:
    """Totals of rounded positions, including sold-out ones for realized profit."""
    held = [item for item in everything if item["quantity"]]
    priced = [item for item in held if item["value"] is not None]
    unpriced = [item for item in held if item["value"] is None]
    with localcontext(PRECISION):
        def total(items: list[dict], field: str) -> Decimal:
            return sum((item[field] for item in items), ZERO)

        nothing_priced = held and not priced
        return {
            "value": None if nothing_priced else money(total(priced, "value")),
            "priced_cost": money(total(priced, "cost")),
            "unrealized_profit":
                None if nothing_priced else money(total(priced, "unrealized_profit")),
            "realized_profit": money(total(everything, "realized_profit")),
            "unpriced_count": len(unpriced),
            "unpriced_cost": money(total(unpriced, "cost")),
        }


def get_portfolio(
    session: Session, user_id: UUID, *, q: str | None, set_id: str | None,
    sort: str, order: str, page: int, kind: str = "all",
) -> dict:
    # Totals add up these rounded amounts, so they match the holdings shown.
    everything = [rounded(item) for item in _positions(session, user_id, kind=kind)]
    held = [item for item in everything if item["quantity"]]
    totals = portfolio_totals(everything)

    needle = _fold(normalize_text(q) or "")
    matches = [
        item for item in held
        if (not set_id or set_key(item) == set_id)
        and any(needle in _fold(item[field])
                for field in ("card_name", "set_name", "card_number"))
    ]
    # Sorting is stable, so this decides ties in either direction.
    matches.sort(key=identity)
    key = SORTS[sort]
    known = [item for item in matches if key(item) is not None]
    known.sort(key=key, reverse=order == "desc")
    matches = known + [item for item in matches if key(item) is None]

    sets = {set_key(item): item["set_name"] for item in held}
    return {
        "totals": totals,
        "holdings": matches[(page - 1) * PAGE_SIZE:page * PAGE_SIZE],
        "page": page, "page_size": PAGE_SIZE, "total": len(matches), "owned_count": len(held),
        "sets": [{"id": key, "name": name} for key, name in
                 sorted(sets.items(), key=lambda pair: (pair[1].casefold(), pair[0]))],
    }


def known_printings(session: Session, user_id: UUID, card_id: str) -> set[str]:
    """Printings with a saved price, plus any the user has already recorded."""
    priced = session.scalars(select(CardPriceRecord.printing).where(
        CardPriceRecord.card_id == card_id, CardPriceRecord.currency == CURRENCY))
    recorded = session.scalars(select(Transaction.printing).where(
        Transaction.user_id == user_id, Transaction.card_id == card_id,
        Transaction.printing.is_not(None)))
    return set(priced) | set(recorded)


def get_card_holding(session: Session, user_id: UUID, card_id: str) -> dict:
    positions = _positions(session, user_id, card_id, kind="card")
    if not positions:
        raise CardNotHeldError
    positions.sort(key=lambda item: (item["printing"] is None, item["printing"] or ""))
    fields = ("card_id", "card_name", "card_number", "set_id", "set_name", "image_url",
              "last_checked_at")
    return {field: positions[0][field] for field in fields} | {
        "known_printings": sorted(known_printings(session, user_id, card_id)),
        "holdings": [rounded(item) for item in positions],
    }


def refresh_prices(
    service: CardService, user_id: UUID, failures: dict[tuple[str, str], datetime]
) -> dict:
    """Refresh the owned cards checked longest ago, within one request's time budget.

    Cards not linked to the current provider cannot be refreshed and are left out.
    Cards that failed in the last 24 hours go behind the others, longest ago
    first, so that they cannot keep filling every place.
    No database transaction is open while the card service contacts the provider.
    """
    session = service.session
    with session.begin():
        owned = [held["card_id"] for held in get_user_holdings(session, user_id)]
        cards = session.execute(
            select(Card.id, Card.checked_at)
            .join(CardExternalId, CardExternalId.card_id == Card.id)
            .where(CardExternalId.provider == service.key, Card.id.in_(owned))
        ).all()
    cutoff = service.clock() - CARD_TTL

    def turn(pair: tuple[datetime | None, str]) -> tuple:
        checked, card_id = pair
        failed_at = failures.get((service.key, card_id))
        recent = failed_at is not None and failed_at > cutoff
        return (recent, failed_at if recent else cutoff,
                checked is not None, checked or cutoff, card_id)

    due = sorted(
        ((utc(checked), card_id) for card_id, checked in cards
         if checked is None or utc(checked) <= cutoff),
        key=turn,
    )
    updated = failed = 0
    for _, card_id in due[:REFRESH_LIMIT]:
        if service.deadline.remaining() <= 0:
            break
        stale = service.card(card_id)["stale"]
        if service.busy:
            break  # Paused or rate limited: the rest stay due and are not failures.
        if stale:
            failures[service.key, card_id] = service.clock()
            failed += 1
        else:
            failures.pop((service.key, card_id), None)
            updated += 1
    return {"updated": updated, "failed": failed, "remaining": len(due) - updated - failed}
