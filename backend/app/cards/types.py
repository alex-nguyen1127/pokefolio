"""The app's own card objects and errors. Providers must speak only these."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from time import monotonic

CARD_TYPES = ("Pokemon", "Trainer", "Energy")
POKEMON_TYPES = (
    "Colorless", "Darkness", "Dragon", "Fairy", "Fighting", "Fire", "Grass",
    "Lightning", "Metal", "Psychic", "Water",
)


class ProviderError(Exception):
    """Base class for every expected provider failure. Messages are never shown to users."""


class ProviderUnavailable(ProviderError):
    """Outage, timeout, pause or request limit."""


class ProviderBusy(ProviderUnavailable):
    """The provider was paused or rate limited, so there is no answer for this item."""


class ProviderNotFound(ProviderError):
    """The provider has no such item."""


class ProviderResponseError(ProviderError):
    """The provider answered with something unusable."""


class ProviderConfigurationError(ProviderError):
    """Card settings name an unknown provider or hold an invalid value."""


class Deadline:
    """Time budget shared by all provider calls made for one app request."""

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self._end = monotonic() + seconds

    def remaining(self) -> float:
        return max(0.0, self._end - monotonic())


@dataclass(frozen=True)
class SearchQuery:
    text: str | None = None
    set_external_id: str | None = None
    rarity: str | None = None
    card_type: str | None = None
    pokemon_type: str | None = None


@dataclass(frozen=True)
class ProviderSet:
    external_id: str
    name: str
    order: int  # Higher is newer.


@dataclass(frozen=True)
class SetCatalog:
    sets: tuple[ProviderSet, ...]


@dataclass(frozen=True)
class CardSummary:
    external_id: str
    name: str
    number: str
    set_external_id: str
    set_name: str
    image_url: str | None = None
    image_large_url: str | None = None


@dataclass(frozen=True)
class CardPrice:
    source: str
    currency: str
    printing: str
    low: Decimal | None = None
    mid: Decimal | None = None
    high: Decimal | None = None
    market: Decimal | None = None
    updated_at: datetime | None = None


@dataclass(frozen=True)
class CardDetail:
    summary: CardSummary
    card_type: str | None = None
    pokemon_types: tuple[str, ...] = ()
    rarity: str | None = None
    hp: int | None = None
    artist: str | None = None
    prices: tuple[CardPrice, ...] = ()


@dataclass(frozen=True)
class SearchPage:
    """One provider page. ``next_cursor`` is opaque; None means there is no more."""

    cards: tuple[CardSummary, ...]
    total: int | None = None
    next_cursor: str | None = None


@dataclass(frozen=True)
class FilterChoices:
    rarities: tuple[str, ...]
