"""Card and sealed product transactions belonging to a user."""

from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _default_traded_on(context) -> date:
    """The UTC date of ``transacted_at`` when one is given, otherwise today."""
    at = context.get_current_parameters().get("transacted_at") or datetime.now(timezone.utc)
    return (at.astimezone(timezone.utc) if at.tzinfo else at).date()


class Transaction(Base):
    __tablename__ = "transactions"
    __table_args__ = (
        CheckConstraint("type IN ('BUY', 'SELL', 'OPEN')", name="ck_transactions_type"),
        CheckConstraint("(card_id IS NULL) <> (sealed_product_id IS NULL)",
                        name="ck_transactions_one_item"),
        CheckConstraint("type <> 'OPEN' OR sealed_product_id IS NOT NULL",
                        name="ck_transactions_open_sealed"),
        CheckConstraint("opened_from IS NULL OR (type = 'BUY' AND card_id IS NOT NULL)",
                        name="ck_transactions_pull"),
        # Left out only when SQLite builds tables from these models, so that a subset
        # without sealed_products can still be created. Migrations always add it.
        ForeignKeyConstraint(["sealed_product_id"], ["sealed_products.id"],
                             name="fk_transactions_sealed_product").ddl_if(dialect="postgresql"),
        CheckConstraint("quantity > 0", name="ck_transactions_quantity_positive"),
        CheckConstraint(
            "price_per_unit >= 0", name="ck_transactions_price_nonnegative"
        ),
        Index("ix_transactions_user_card_date", "user_id", "card_id", "traded_on"),
        Index("ix_transactions_user_sealed_date", "user_id", "sealed_product_id", "traded_on"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False, index=True
    )
    card_id: Mapped[str | None] = mapped_column(
        String(50), ForeignKey("cards.id"), nullable=True, index=True
    )
    type: Mapped[str] = mapped_column(String(4), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    price_per_unit: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    transacted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    # Named by the app; None means "not specified".
    printing: Mapped[str | None] = mapped_column(Text, nullable=True)
    traded_on: Mapped[date] = mapped_column(
        Date, nullable=False, default=_default_traded_on, server_default=func.current_date()
    )
    # Exactly one of card_id and sealed_product_id is set.
    sealed_product_id: Mapped[str | None] = mapped_column(String(50), index=True)
    # The opening a card was pulled from.
    opened_from: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("transactions.id", name="fk_transactions_opened_from"),
        index=True,
    )
