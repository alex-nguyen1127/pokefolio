"""Saved sealed products and one user's holding of a product. Nothing here calls a provider."""

from decimal import Decimal, localcontext
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.cards.set_names import words
from app.models import (
    Card, CardPriceRecord, SealedPriceRecord, SealedProduct, SealedSync, Transaction,
)
from app.sealed.registry import provider_key
from app.sealed.types import SEALED_TYPES
from app.services.portfolio import (
    CURRENCY, HISTORY_ORDER, PAGE_SIZE, PRECISION, ZERO, Position, apply_transaction,
    build_positions, ledger_item, load_positions, money, replay_order, rounded,
)


class ProductNotHeldError(Exception):
    pass


class UnknownProductError(Exception):
    pass


def _set_key():
    """As for holdings: the card set's ID when matched, else the set's name."""
    return func.coalesce(SealedProduct.set_id, "name:" + SealedProduct.set_name)


def _newest_first():
    return (SealedProduct.released_on.is_(None), SealedProduct.released_on.desc(),
            func.lower(SealedProduct.set_name))


def _downloaded(session: Session) -> bool:
    row = session.get(SealedSync, (provider_key(), ""))
    return row is not None and row.synced_at is not None


def _prices(session: Session, product_ids: list[str]) -> dict[str, SealedPriceRecord]:
    """The price used per product: the first source that has a market price."""
    result: dict[str, SealedPriceRecord] = {}
    for price in session.scalars(select(SealedPriceRecord).where(
            SealedPriceRecord.sealed_product_id.in_(product_ids),
            SealedPriceRecord.currency == CURRENCY,
    ).order_by(SealedPriceRecord.market.is_(None), SealedPriceRecord.source)):
        result.setdefault(price.sealed_product_id, price)
    return result


def _summary(product: SealedProduct, price: SealedPriceRecord | None) -> dict:
    return {
        "id": product.id, "name": product.name, "type": product.type, "set_id": product.set_id,
        "set_name": product.set_name, "image_url": product.image_url,
        "market_price": price.market if price else None,
        "price_updated_at": price.updated_at if price else None,
    }


def _conditions(session: Session, q: str | None, set_id: str | None,
                type: str | None) -> list:
    filters = []
    if q:
        needle = q.lower().replace("’", "'").replace("é", "e")
        found = [
            func.replace(func.replace(func.lower(column), "’", "'"), "é", "e")
            .contains(needle, autoescape=True)
            for column in (SealedProduct.name, SealedProduct.set_name)]
        # Also the sets whose name holds every typed word, as card search reads words.
        wanted = words(q)
        if wanted:
            found.append(SealedProduct.set_name.in_([
                name for name in session.scalars(select(SealedProduct.set_name).distinct())
                if wanted <= words(name)]))
        filters.append(or_(*found))
    if set_id:
        filters.append(_set_key() == set_id)
    if type:
        filters.append(SealedProduct.type == type)
    return filters


def _default_order():
    return *_newest_first(), func.lower(SealedProduct.name), SealedProduct.id


def all_matches(session: Session, *, q: str | None, set_id: str | None,
                type: str | None) -> list[dict]:
    """Every matching product in the order of the unsorted search, for sorting."""
    filters = _conditions(session, q, set_id, type)
    products = session.scalars(
        select(SealedProduct).where(*filters).order_by(*_default_order())).all()
    prices = _prices(session, [product.id for product in products])
    return [_summary(product, prices.get(product.id)) for product in products]


def first_download_complete(session: Session) -> bool:
    return _downloaded(session)


def search_sealed(session: Session, *, q: str | None, set_id: str | None,
                  type: str | None, page: int) -> dict:
    filters = _conditions(session, q, set_id, type)
    total = session.scalar(select(func.count()).select_from(SealedProduct).where(*filters))
    products = session.scalars(
        select(SealedProduct).where(*filters)
        .order_by(*_default_order())
        .limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE)).all()
    prices = _prices(session, [product.id for product in products])
    return {
        "products": [_summary(product, prices.get(product.id)) for product in products],
        "page": page, "page_size": PAGE_SIZE, "total": total,
        "first_download_complete": _downloaded(session),
    }


def sealed_filters(session: Session) -> dict:
    rows = session.execute(
        select(SealedProduct.set_id, SealedProduct.set_name, SealedProduct.released_on)
        .group_by(SealedProduct.set_id, SealedProduct.set_name, SealedProduct.released_on)
        .order_by(*_newest_first(), SealedProduct.set_id)).all()
    sets: dict[str, str] = {}
    for set_id, name, _ in rows:
        sets.setdefault(set_id or "name:" + name, name)
    return {
        "sets": [{"id": set_id, "name": name} for set_id, name in sets.items()],
        "types": list(SEALED_TYPES), "first_download_complete": _downloaded(session),
    }


def sealed_detail(session: Session, product_id: str) -> dict:
    product = session.get(SealedProduct, product_id)
    if product is None:
        raise UnknownProductError
    price = _prices(session, [product_id]).get(product_id)
    return _summary(product, price) | {
        "currency": CURRENCY, "source": price.source if price else None,
        "low_price": price.low if price else None, "mid_price": price.mid if price else None,
        "high_price": price.high if price else None,
        "checked_at": price.saved_at if price else None,
    }


def get_sealed_holding(session: Session, user_id: UUID, product_id: str) -> dict:
    """The numbers, transactions and openings of one product. Four queries."""
    rows, prices = load_positions(session, user_id, kind="sealed", product_id=product_id)
    if not rows:
        raise ProductNotHeldError
    holding = build_positions(rows, prices)[0]
    openings = []
    with localcontext(PRECISION):
        held = Position(0, ZERO, ZERO)
        for item, _ in sorted(rows, key=lambda row: replay_order(row[0])):
            before, held = held, apply_transaction(held, item)
            if item.type == "OPEN":
                openings.append((item, held.opened - before.opened))
    return {
        "holding": rounded(holding),
        "transactions": holding["transactions"],
        "openings": _openings(session, user_id, openings[::-1]),
    }


def _openings(session: Session, user_id: UUID,
              openings: list[tuple[Transaction, Decimal]]) -> list[dict]:
    pulled = [Transaction.user_id == user_id,
              Transaction.opened_from.in_([item.id for item, _ in openings])]
    rows = session.execute(
        select(Transaction, Card).join(Card, Card.id == Transaction.card_id)
        .where(*pulled).order_by(*HISTORY_ORDER)).all()
    markets: dict[tuple[str, str], Decimal] = {}
    for price in session.scalars(select(CardPriceRecord).where(
            CardPriceRecord.card_id.in_(select(Transaction.card_id).where(*pulled)),
            CardPriceRecord.currency == CURRENCY, CardPriceRecord.market.is_not(None),
    ).order_by(CardPriceRecord.source)):
        markets.setdefault((price.card_id, price.printing), price.market)

    result = []
    for opening, removed in openings:
        pulls = []
        for item, card in rows:
            if item.opened_from != opening.id:
                continue
            market = markets.get((card.id, item.printing))
            pulls.append(ledger_item(item, card) | {
                "market_price": market,
                "value": None if market is None else money(item.quantity * market)})
        priced = [pull["value"] for pull in pulls if pull["value"] is not None]
        worth = None if pulls and not priced else money(sum(priced, ZERO))
        cost = money(removed)
        result.append({
            "transaction_id": opening.id, "traded_on": opening.traded_on,
            "quantity": opening.quantity, "cost": cost, "pulls": pulls, "pulls_value": worth,
            "unpriced_pulls": len(pulls) - len(priced),
            "result": None if worth is None else money(worth - cost),
        })
    return result
