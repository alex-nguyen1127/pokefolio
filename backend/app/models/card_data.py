"""Card sets, links to external APIs, latest prices and the provider cache."""

from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    DateTime, ForeignKey, Integer, Numeric, String, Text, UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class CardSet(Base):
    __tablename__ = "card_sets"

    id: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    series: Mapped[str | None] = mapped_column(String(255))
    display_order: Mapped[int | None] = mapped_column(Integer)  # Higher is newer.


class CardExternalId(Base):
    __tablename__ = "card_external_ids"
    __table_args__ = (UniqueConstraint("card_id", "provider", name="uq_card_external_ids_card"),)

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    external_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    card_id: Mapped[str] = mapped_column(String(50), ForeignKey("cards.id"), nullable=False)


class CardSetExternalId(Base):
    __tablename__ = "card_set_external_ids"
    __table_args__ = (UniqueConstraint("set_id", "provider", name="uq_card_set_external_ids_set"),)

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    external_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    set_id: Mapped[str] = mapped_column(String(50), ForeignKey("card_sets.id"), nullable=False)


class CardPriceRecord(Base):
    __tablename__ = "card_prices"

    card_id: Mapped[str] = mapped_column(String(50), ForeignKey("cards.id"), primary_key=True)
    source: Mapped[str] = mapped_column(String(50), primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), primary_key=True)
    printing: Mapped[str] = mapped_column(String(100), primary_key=True)
    low: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    mid: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    high: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    market: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CardApiCache(Base):
    __tablename__ = "card_api_cache"

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
