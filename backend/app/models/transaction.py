"""Card purchases and sales belonging to a user."""

from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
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
        CheckConstraint("type IN ('BUY', 'SELL')", name="ck_transactions_type"),
        CheckConstraint("quantity > 0", name="ck_transactions_quantity_positive"),
        CheckConstraint(
            "price_per_unit >= 0", name="ck_transactions_price_nonnegative"
        ),
        Index("ix_transactions_user_card_date", "user_id", "card_id", "traded_on"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False, index=True
    )
    card_id: Mapped[str] = mapped_column(
        String(50), ForeignKey("cards.id"), nullable=False, index=True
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
