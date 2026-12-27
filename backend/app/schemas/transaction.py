"""Transaction input validation and saved transaction responses."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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


class PortfolioTransactionCreate(BaseModel):
    """A sealed purchase, sale or opening, or a card pulled from an opening."""

    sealed_product_id: str | None = Field(default=None, min_length=1, max_length=50,
                                          pattern=r"^[^\x00]*$")
    card_id: str | None = Field(default=None, min_length=1, max_length=50,
                                pattern=r"^[^\x00]*$")
    type: Literal["BUY", "SELL", "OPEN"]
    quantity: int = Field(strict=True, gt=0, le=2_147_483_647)
    price_per_unit: Decimal | None = Field(
        default=None, ge=0, le=Decimal("9999999999.99"), max_digits=12, decimal_places=2,
        allow_inf_nan=False,
    )
    printing: str | None = Field(default=None, min_length=1, max_length=100)
    opened_from: UUID | None = None
    traded_on: date | None = None

    _not_future = field_validator("traded_on")(TransactionCreate.reject_future_dates.__func__)

    @field_validator("price_per_unit")
    @classmethod
    def reject_extra_decimal_places(cls, value: Decimal | None) -> Decimal | None:
        if value is not None and value.as_tuple().exponent < -2:
            raise ValueError("price_per_unit must have at most two decimal places")
        return value

    @model_validator(mode="after")
    def check_kind(self):
        if (self.card_id is None) == (self.sealed_product_id is None):
            raise ValueError("Give exactly one of card_id and sealed_product_id")
        if self.card_id is not None:
            if self.type != "BUY" or self.opened_from is None:
                raise ValueError("A card here is a BUY that names its opening")
        else:
            if self.opened_from is not None or self.printing is not None:
                raise ValueError("A sealed product has no printing or opening")
            if self.type == "OPEN":
                if self.price_per_unit:
                    raise ValueError("Opening has no price")
            elif self.price_per_unit is None:
                raise ValueError("price_per_unit is required")
        return self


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


class PortfolioHistoryItem(TransactionHistoryItem):
    """A transaction of either kind. For a sealed one ``card_id`` is null."""

    kind: Literal["card", "sealed"]
    card_id: str | None
    sealed_product_id: str | None
    product_type: str | None
    type: Literal["BUY", "SELL", "OPEN"]
    opened_from: UUID | None


class PortfolioHistoryResponse(BaseModel):
    transactions: list[PortfolioHistoryItem]
    limit: int
    offset: int
    total: int
