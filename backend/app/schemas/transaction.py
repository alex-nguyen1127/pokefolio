"""Transaction input validation and saved transaction responses."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


class TransactionCreate(BaseModel):
    card_id: str = Field(min_length=1, max_length=50)
    type: Literal["BUY", "SELL"]
    quantity: int = Field(strict=True, gt=0, le=2_147_483_647)
    price_per_unit: Decimal = Field(
        ge=0, le=Decimal("9999999999.99"), max_digits=12, decimal_places=2,
        allow_inf_nan=False,
    )
    printing: str | None = Field(default=None, min_length=1, max_length=100)
    traded_on: date | None = None

    @field_validator("traded_on")
    @classmethod
    def reject_future_dates(cls, value: date | None) -> date | None:
        # One day of leeway for time zones ahead of the server.
        if value and value > datetime.now(timezone.utc).date() + timedelta(days=1):
            raise ValueError("traded_on cannot be in the future")
        return value

    @field_validator("price_per_unit")
    @classmethod
    def reject_extra_decimal_places(cls, value: Decimal) -> Decimal:
        # Also reject extra trailing zeros rather than normalizing precision.
        if value.as_tuple().exponent < -2:
            raise ValueError("price_per_unit must have at most two decimal places")
        return value


class TransactionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID
    card_id: str
    type: Literal["BUY", "SELL"]
    quantity: int
    price_per_unit: Decimal
    transacted_at: datetime
    created_at: datetime
    printing: str | None
    traded_on: date


class TransactionHistoryItem(TransactionResponse):
    card_name: str
    set_name: str
    card_number: str
    image_url: str | None


class TransactionHistoryResponse(BaseModel):
    transactions: list[TransactionResponse]
    limit: int
    offset: int
    total: int


class PortfolioHistoryResponse(BaseModel):
    transactions: list[TransactionHistoryItem]
    limit: int
    offset: int
    total: int
