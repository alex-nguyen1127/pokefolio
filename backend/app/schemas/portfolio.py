"""Portfolio API response models."""

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

from app.schemas.transaction import TransactionHistoryItem


class HoldingResponse(BaseModel):
    card_id: str
    quantity_owned: int


class HoldingsResponse(BaseModel):
    holdings: list[HoldingResponse]


class CardFields(BaseModel):
    card_id: str
    card_name: str
    card_number: str
    set_id: str | None
    set_name: str
    image_url: str | None


class ItemFields(CardFields):
    """A card or a sealed product. For a sealed one ``card_id`` is null."""

    kind: Literal["card", "sealed"] = "card"
    card_id: str | None
    sealed_product_id: str | None = None
    product_type: str | None = None


class PositionResponse(ItemFields):
    """One card in one printing, or one sealed product. Money is in USD, rounded to cents."""

    printing: str | None
    quantity: int
    average_cost: Decimal | None
    cost: Decimal
    realized_profit: Decimal
    market_price: Decimal | None
    value: Decimal | None
    unrealized_profit: Decimal | None
    price_updated_at: datetime | None
    last_checked_at: datetime | None
    last_traded_on: date


class PortfolioTotals(BaseModel):
    value: Decimal | None
    priced_cost: Decimal
    unrealized_profit: Decimal | None
    realized_profit: Decimal
    unpriced_count: int
    unpriced_cost: Decimal


class OwnedSet(BaseModel):
    id: str
    name: str


class PortfolioResponse(BaseModel):
    totals: PortfolioTotals
    holdings: list[PositionResponse]
    page: int
    page_size: int
    total: int
    owned_count: int
    sets: list[OwnedSet]


class PositionDetail(PositionResponse):
    transactions: list[TransactionHistoryItem]


class CardHoldingResponse(CardFields):
    last_checked_at: datetime | None
    known_printings: list[str]
    holdings: list[PositionDetail]


class RefreshPricesResponse(BaseModel):
    updated: int
    failed: int
    remaining: int
