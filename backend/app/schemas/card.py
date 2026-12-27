"""Card API response models. Only app IDs are exposed."""

from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel


class CardItem(BaseModel):
    id: str
    name: str
    number: str
    set_id: str | None
    set_name: str
    image_url: str | None


class CardResult(CardItem):
    """A card in search results, with its price from the daily price list."""

    price: Decimal | None = None  # Left out when there is none.
    price_from: bool = False  # Left out unless versions have different listings.


class CardSearchResponse(BaseModel):
    cards: list[CardResult]
    page: int
    page_size: int
    total: int | None
    has_more: bool
    stale: bool
    incomplete: bool
    data_source: str
    more_sets: bool = False  # Left out unless more sets matched than were searched.


class CardSetItem(BaseModel):
    id: str
    name: str
    series: str | None


class CardSetsResponse(BaseModel):
    sets: list[CardSetItem]
    stale: bool
    incomplete: bool


class CardFiltersResponse(BaseModel):
    rarities: list[str]
    categories: list[str]
    types: list[str]
    stale: bool
    incomplete: bool


class CardPriceItem(BaseModel):
    source: str
    currency: str
    printing: str
    low: Decimal | None
    mid: Decimal | None
    high: Decimal | None
    market: Decimal | None
    updated_at: datetime | None


class CardDetailResponse(CardItem):
    image_large_url: str | None
    card_type: str | None
    types: list[str]
    rarity: str | None
    hp: int | None
    artist: str | None
    prices: list[CardPriceItem]
    last_checked_at: datetime | None
    data_source: str | None
    stale: bool
