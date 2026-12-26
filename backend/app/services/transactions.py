"""Transaction creation, deletion and user-scoped history queries."""

from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import (
    Card, SealedPriceHistory, SealedPriceRecord, SealedProduct, Transaction, User,
)
from app.schemas.transaction import PortfolioTransactionCreate, TransactionCreate
from app.services.portfolio import (
    CURRENCY, HISTORY_ORDER, known_printings, ledger_item, never_negative,
)


class UserNotFoundError(Exception):
    pass


class CardNotFoundError(Exception):
    pass


class InsufficientHoldingsError(Exception):
    pass


class UnknownPrintingError(Exception):
    pass


class TransactionNotFoundError(Exception):
    pass


class ProductNotFoundError(Exception):
    pass


class OpeningNotFoundError(Exception):
    pass


class BeforeOpeningError(Exception):
    pass


class LinkedPullsError(Exception):
    pass


class SealedDependencyError(InsufficientHoldingsError):
    pass


def get_user_transactions(
    session: Session, user_id: UUID, limit: int, offset: int
) -> tuple[list[Transaction], int]:
    """Return a newest-first page and the user's total card transaction count."""
    if session.get(User, user_id) is None:
        raise UserNotFoundError
    total = session.scalar(
        select(func.count()).select_from(Transaction)
        .where(Transaction.user_id == user_id, Transaction.card_id.is_not(None))
    )
    transactions = session.scalars(
        select(Transaction)
        .where(Transaction.user_id == user_id, Transaction.card_id.is_not(None))
        .order_by(
            Transaction.transacted_at.desc(),
            Transaction.created_at.desc(),
            Transaction.id.desc(),
        )
        .limit(limit)
        .offset(offset)
    ).all()
    return list(transactions), total


def _fold(column):
    return func.replace(func.replace(func.lower(column), "’", "'"), "é", "e")


def search_history(
    session: Session, user_id: UUID, limit: int, offset: int, *,
    text: str | None = None, type: str | None = None, card_id: str | None = None,
    from_date: date | None = None, to_date: date | None = None, kind: str = "all",
) -> tuple[list[dict], int]:
    """Return matching transactions with item details, newest trade date first."""
    filters = [Transaction.user_id == user_id]
    if kind == "card":
        filters.append(Transaction.card_id.is_not(None))
    elif kind == "sealed":
        filters.append(Transaction.sealed_product_id.is_not(None))
    if text:
        needle = text.lower().replace("’", "'").replace("é", "e")
        filters.append(or_(*(
            _fold(column).contains(needle, autoescape=True)
            for column in (Card.name, Card.set_name, Card.card_number,
                           SealedProduct.name, SealedProduct.set_name))))
    if type:
        filters.append(Transaction.type == type)
    if card_id:
        filters.append(Transaction.card_id == card_id)
    if from_date:
        filters.append(Transaction.traded_on >= from_date)
    if to_date:
        filters.append(Transaction.traded_on <= to_date)

    def joined(statement):
        return (statement.outerjoin(Card, Card.id == Transaction.card_id)
                .outerjoin(SealedProduct, SealedProduct.id == Transaction.sealed_product_id)
                .where(*filters))

    total = session.scalar(joined(select(func.count()).select_from(Transaction)))
    rows = session.execute(
        joined(select(Transaction, Card, SealedProduct))
        .order_by(*HISTORY_ORDER).limit(limit).offset(offset)
    ).all()
    return [ledger_item(item, card or product) for item, card, product in rows], total


def _lock_user(session: Session, user_id: UUID) -> None:
    """All BUY, SELL and delete writes must take this lock first.

    PostgreSQL's default READ COMMITTED isolation lets a waiting writer see the
    prior writer's commit in later queries. SQLite does not implement this row lock.
    """
    if session.scalar(select(User).where(User.id == user_id).with_for_update()) is None:
        raise UserNotFoundError


def _same_holding(
    session: Session, user_id: UUID, card_id: str, printing: str | None
) -> list[Transaction]:
    return list(session.scalars(select(Transaction).where(
        Transaction.user_id == user_id, Transaction.card_id == card_id,
        Transaction.printing == printing,  # None compiles to IS NULL.
    )))


def create_transaction(
    session: Session, user_id: UUID, data: TransactionCreate
) -> Transaction:
    """Lock, validate, and save atomically; caller must supply an idle session."""
    with session.begin():
        _lock_user(session, user_id)
        if session.get(Card, data.card_id) is None:
            raise CardNotFoundError
        if data.printing is not None and data.printing not in known_printings(
                session, user_id, data.card_id):
            raise UnknownPrintingError
        # Set after the lock, so entry order follows the order writes are applied.
        now = datetime.now(timezone.utc)
        transaction = Transaction(
            user_id=user_id, created_at=now,
            **data.model_dump() | {"traded_on": data.traded_on or now.date()})
        if data.type == "SELL":
            held = _same_holding(session, user_id, data.card_id, data.printing)
            # Not yet added, so give it a tie-breaker for the replay only.
            transaction.id = uuid4()
            if not never_negative([*held, transaction]):
                raise InsufficientHoldingsError
        session.add(transaction)
        session.flush()
        session.refresh(transaction)
        # Keep loaded response fields available even for expire_on_commit=True
        # callers. Flush/refresh failures still roll back the enclosing block.
        session.expunge(transaction)
    return transaction


def _same_product(session: Session, user_id: UUID, product_id: str) -> list[Transaction]:
    return list(session.scalars(select(Transaction).where(
        Transaction.user_id == user_id, Transaction.sealed_product_id == product_id)))


def _first_price_point(session: Session, product_id: str) -> None:
    """Start a product's history with its saved price, dated when the app got it."""
    if session.scalar(select(SealedPriceHistory.id).where(
            SealedPriceHistory.sealed_product_id == product_id).limit(1)) is not None:
        return
    session.add_all(SealedPriceHistory(
        sealed_product_id=product_id, source=price.source, currency=price.currency,
        market=price.market, updated_at=price.updated_at, saved_at=price.saved_at,
    ) for price in session.scalars(select(SealedPriceRecord).where(
        SealedPriceRecord.sealed_product_id == product_id,
        SealedPriceRecord.currency == CURRENCY)))


def create_portfolio_transaction(
    session: Session, user_id: UUID, data: PortfolioTransactionCreate
) -> dict:
    """A sealed BUY, SELL or OPEN, or a pulled card; locked and atomic like the rest."""
    with session.begin():
        _lock_user(session, user_id)
        now = datetime.now(timezone.utc)
        values = data.model_dump() | {
            "traded_on": data.traded_on or now.date(),
            "price_per_unit": data.price_per_unit or 0,
        }
        transaction = Transaction(id=uuid4(), user_id=user_id, created_at=now, **values)
        if data.card_id is not None:
            thing = session.get(Card, data.card_id)
            if thing is None:
                raise CardNotFoundError
            if data.printing is not None and data.printing not in known_printings(
                    session, user_id, data.card_id):
                raise UnknownPrintingError
            opening = session.scalar(select(Transaction).where(
                Transaction.id == data.opened_from, Transaction.user_id == user_id,
                Transaction.type == "OPEN"))
            if opening is None:
                raise OpeningNotFoundError
            if transaction.traded_on < opening.traded_on:
                raise BeforeOpeningError
        else:
            thing = session.get(SealedProduct, data.sealed_product_id)
            if thing is None:
                raise ProductNotFoundError
            if data.type == "BUY":
                _first_price_point(session, thing.id)
            elif not never_negative(
                    [*_same_product(session, user_id, thing.id), transaction]):
                raise InsufficientHoldingsError
        session.add(transaction)
        session.flush()
        session.refresh(transaction)
        result = ledger_item(transaction, thing)
    return result


def delete_transaction(session: Session, user_id: UUID, transaction_id: UUID) -> None:
    """Delete one of the user's transactions unless later ones depend on it."""
    with session.begin():
        _lock_user(session, user_id)
        transaction = session.scalar(select(Transaction).where(
            Transaction.id == transaction_id, Transaction.user_id == user_id))
        if transaction is None:
            raise TransactionNotFoundError
        if transaction.type == "OPEN" and session.scalar(select(Transaction.id).where(
                Transaction.opened_from == transaction.id).limit(1)) is not None:
            raise LinkedPullsError
        if transaction.type == "BUY":
            sealed = transaction.sealed_product_id is not None
            held = (_same_product(session, user_id, transaction.sealed_product_id) if sealed
                    else _same_holding(
                        session, user_id, transaction.card_id, transaction.printing))
            if not never_negative(item for item in held if item.id != transaction.id):
                raise SealedDependencyError if sealed else InsufficientHoldingsError
        session.delete(transaction)
