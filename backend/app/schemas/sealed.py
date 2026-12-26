"""Sealed product response models. Money is in USD."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel

from app.schemas.portfolio import PositionResponse
from app.schemas.transaction import PortfolioHistoryItem


class SealedSummary(BaseModel):
    id: str
    name: str
    type: str
    set_id: str | None
    set_name: str
    image_url: str | None
    market_price: Decimal | None
    price_updated_at: datetime | None


class SealedSearchResponse(BaseModel):
    products: list[SealedSummary]
    page: int
    page_size: int
    total: int
    first_download_complete: bool


class SealedSet(BaseModel):
    id: str
    name: str


class SealedFiltersResponse(BaseModel):
    sets: list[SealedSet]
    types: list[str]
    first_download_complete: bool


class SealedDetailResponse(SealedSummary):
    currency: str
    source: str | None
    low_price: Decimal | None
    mid_price: Decimal | None
    high_price: Decimal | None
    checked_at: datetime | None  # When the app got this price.


class Pull(PortfolioHistoryItem):
    market_price: Decimal | None
    value: Decimal | None


class Opening(BaseModel):
    transaction_id: UUID
    traded_on: date
    quantity: int
    cost: Decimal
    pulls: list[Pull]
    pulls_value: Decimal | None  # None when there are pulls and none has a price.
    unpriced_pulls: int
    result: Decimal | None


class SealedHoldingResponse(BaseModel):
    holding: PositionResponse
    transactions: list[PortfolioHistoryItem]
    openings: list[Opening]
