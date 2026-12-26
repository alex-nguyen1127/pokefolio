"""Transaction creation, deletion and user-scoped history queries."""

from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import Card, Transaction, User
from app.schemas.transaction import TransactionCreate
from app.services.portfolio import (
    HISTORY_ORDER, history_item, known_printings, never_negative,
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


def get_user_transactions(
    session: Session, user_id: UUID, limit: int, offset: int
) -> tuple[list[Transaction], int]:
    """Return a newest-first page and the user's total transaction count."""
    if session.get(User, user_id) is None:
        raise UserNotFoundError
    total = session.scalar(
        select(func.count()).select_from(Transaction).where(Transaction.user_id == user_id)
    )
    transactions = session.scalars(
        select(Transaction)
        .where(Transaction.user_id == user_id)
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
    from_date: date | None = None, to_date: date | None = None,
) -> tuple[list[dict], int]:
    """Return matching transactions with card details, newest trade date first."""
    filters = [Transaction.user_id == user_id]
    if text:
        needle = text.lower().replace("’", "'").replace("é", "e")
        filters.append(or_(*(
            _fold(column).contains(needle, autoescape=True)
            for column in (Card.name, Card.set_name, Card.card_number))))
    if type:
        filters.append(Transaction.type == type)
    if card_id:
        filters.append(Transaction.card_id == card_id)
    if from_date:
        filters.append(Transaction.traded_on >= from_date)
    if to_date:
        filters.append(Transaction.traded_on <= to_date)
    total = session.scalar(
        select(func.count()).select_from(Transaction)
        .join(Card, Card.id == Transaction.card_id).where(*filters)
    )
    rows = session.execute(
        select(Transaction, Card).join(Card, Card.id == Transaction.card_id)
        .where(*filters).order_by(*HISTORY_ORDER).limit(limit).offset(offset)
    ).all()
    return [history_item(item, card) for item, card in rows], total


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


def delete_transaction(session: Session, user_id: UUID, transaction_id: UUID) -> None:
    """Delete one of the user's transactions unless later sales depend on it."""
    with session.begin():
        _lock_user(session, user_id)
        transaction = session.scalar(select(Transaction).where(
            Transaction.id == transaction_id, Transaction.user_id == user_id))
        if transaction is None:
            raise TransactionNotFoundError
        if transaction.type == "BUY" and not never_negative(
            item for item in _same_holding(
                session, user_id, transaction.card_id, transaction.printing)
            if item.id != transaction.id
        ):
            raise InsufficientHoldingsError
        session.delete(transaction)
