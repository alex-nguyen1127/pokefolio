"""The sorted search's response: cards and sealed products in one list."""

from pydantic import BaseModel

from app.schemas.card import CardResult
from app.schemas.sealed import SealedSummary


class SortedItem(BaseModel):
    """Exactly one of the two is present."""

    card: CardResult | None = None
    product: SealedSummary | None = None


class SortedSearchResponse(BaseModel):
    items: list[SortedItem]
    page: int
    page_size: int
    total: int  # Items in the whole sorted list.
    card_total: int | None  # None while some cards may be missing.
    sealed_total: int
    stale: bool
    incomplete: bool
    more_sets: bool
    first_download_complete: bool
    cards_failed: bool
    sealed_failed: bool
    data_source: str | None
