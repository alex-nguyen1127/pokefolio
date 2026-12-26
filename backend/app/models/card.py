"""Pokémon TCG card metadata."""

from datetime import datetime

from sqlalchemy import DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Card(Base):
    __tablename__ = "cards"

    # App-owned identifier. External API IDs live in card_external_ids.
    id: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    set_name: Mapped[str] = mapped_column(String(255), nullable=False)
    card_number: Mapped[str] = mapped_column(String(50), nullable=False)
    image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    # card_sets.id, without a constraint so that cards never depend on that table.
    set_id: Mapped[str | None] = mapped_column(String(50))
    card_type: Mapped[str | None] = mapped_column(String(20))
    # "|Fire|Water|", so one type can be matched on any database.
    pokemon_types: Mapped[str | None] = mapped_column(String(200))
    rarity: Mapped[str | None] = mapped_column(String(100))
    hp: Mapped[int | None] = mapped_column(Integer)
    artist: Mapped[str | None] = mapped_column(String(255))
    image_large_url: Mapped[str | None] = mapped_column(Text)
    # Last successful detail and price check, and which provider answered it.
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    checked_provider: Mapped[str | None] = mapped_column(String(50))
