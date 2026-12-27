"""Analytics API response models. Money is in USD, rounded to cents."""

from datetime import date
from decimal import Decimal

from pydantic import BaseModel

from app.schemas.portfolio import ItemFields, PortfolioTotals


class PerformancePoint(BaseModel):
    date: date
    total_cost: Decimal
    priced_cost: Decimal
    realized_profit: Decimal
    value: Decimal | None
    total_profit: Decimal | None
    unpriced_count: int
    estimated: bool


class PerformanceResponse(BaseModel):
    first_price_date: date | None
    points: list[PerformancePoint]


class AnalyticsTotals(PortfolioTotals):
    total_cost: Decimal
    total_profit: Decimal | None


class AllocationGroup(BaseModel):
    id: str | None  # None for "Other".
    name: str
    set_name: str | None  # Card groups only.
    card_number: str | None  # Card groups only.
    kind: str | None = None  # "card" or "sealed", in the split by item only.
    value: Decimal
    percentage: Decimal


class Allocation(BaseModel):
    set: list[AllocationGroup]
    card: list[AllocationGroup]
    rarity: list[AllocationGroup]


class RankedHolding(ItemFields):
    printing: str | None
    quantity: int
    cost: Decimal
    value: Decimal
    unrealized_profit: Decimal
    return_percentage: Decimal | None


class Ranking(BaseModel):
    by_percentage: list[RankedHolding]
    by_amount: list[RankedHolding]


class Sale(ItemFields):
    printing: str | None
    quantity_sold: int
    quantity_owned: int
    realized_profit: Decimal


class BreakdownResponse(BaseModel):
    owned_count: int
    has_history: bool  # Any transaction of this kind, even with nothing owned now.
    totals: AnalyticsTotals
    allocation: Allocation
    by_kind: list[AllocationGroup]  # Cards versus sealed.
    opened_cost: Decimal  # Spent on openings; part of realized profit, not of sales.
    best: Ranking
    worst: Ranking
    sales: list[Sale]
