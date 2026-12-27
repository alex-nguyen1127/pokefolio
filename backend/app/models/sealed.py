"""Sealed products, their links to external APIs, prices and sync state."""

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class SealedProduct(Base):
    __tablename__ = "sealed_products"

    # App-owned identifier. External API IDs live in sealed_external_ids.
    id: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    type: Mapped[str] = mapped_column(String(20), nullable=False)
    set_name: Mapped[str] = mapped_column(String(255), nullable=False)
    set_id: Mapped[str | None] = mapped_column(String(50))  # card_sets.id, when matched.
    image_url: Mapped[str | None] = mapped_column(Text)
    released_on: Mapped[date | None] = mapped_column(Date)  # For "newest set first".
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class SealedExternalId(Base):
    __tablename__ = "sealed_external_ids"
    __table_args__ = (
        UniqueConstraint("sealed_product_id", "provider", name="uq_sealed_external_ids_product"),
    )

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    external_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    sealed_product_id: Mapped[str] = mapped_column(
        String(50), ForeignKey("sealed_products.id"), nullable=False)
    group_id: Mapped[str] = mapped_column(String(100), nullable=False)  # The provider's.


class SealedPriceRecord(Base):
    __tablename__ = "sealed_prices"

    sealed_product_id: Mapped[str] = mapped_column(
        String(50), ForeignKey("sealed_products.id"), primary_key=True)
    source: Mapped[str] = mapped_column(String(50), primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), primary_key=True)
    low: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    mid: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    high: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    market: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # Provider's.
    saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class SealedPriceHistory(Base):
    """A traded product's market price at one successful check. Rows are only added."""

    __tablename__ = "sealed_price_history"
    __table_args__ = (
        Index("ix_sealed_price_history_product_saved", "sealed_product_id", "saved_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    sealed_product_id: Mapped[str] = mapped_column(
        String(50), ForeignKey("sealed_products.id"), nullable=False)
    source: Mapped[str] = mapped_column(String(50), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    market: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))  # Null: no price found.
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CardListPrice(Base):
    """A single card as the daily price list has it. Only search shows these prices."""

    __tablename__ = "card_list_prices"
    __table_args__ = (Index("ix_card_list_prices_group", "provider", "group_id"),)

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    external_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    group_id: Mapped[str] = mapped_column(String(100), nullable=False)  # The provider's.
    set_name: Mapped[str] = mapped_column(String(255), nullable=False)
    number: Mapped[str] = mapped_column(String(50), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    price: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))  # The lowest market price.
    several: Mapped[bool] = mapped_column(Boolean, nullable=False)  # Versions with a price.
    saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class SealedSync(Base):
    """One row per provider group, and one with an empty ``group_id`` for the whole source."""

    __tablename__ = "sealed_sync"

    provider: Mapped[str] = mapped_column(String(50), primary_key=True)
    group_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    published: Mapped[str | None] = mapped_column(String(40))  # The update last saved.
    modified: Mapped[str | None] = mapped_column(String(40))  # When the products were read.
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # On the source's own row, today's requests and the download lease. On a group's
    # row, request_count counts failures in a row and lease_until says when it is due again.
    request_day: Mapped[date | None] = mapped_column(Date)
    request_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    lease_owner: Mapped[str | None] = mapped_column(String(32))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
