"""The one interface every sealed product source implements."""

from abc import ABC, abstractmethod
from datetime import datetime

from app.cards.types import Deadline
from app.sealed.types import ProductList, SealedGroup, SealedPrice


class SealedProvider(ABC):
    """Each method makes exactly one request, so the daily request cap stays true.

    Adapters raise only ``ProviderError`` subclasses for expected failures. A
    malformed answer raises; it is never returned as an empty or partial one.
    """

    @abstractmethod
    def last_updated(self, deadline: Deadline) -> datetime:
        """When the provider last published its data."""

    @abstractmethod
    def list_groups(self, deadline: Deadline) -> tuple[SealedGroup, ...]:
        """Every group of products."""

    @abstractmethod
    def list_products(self, group_id: str, deadline: Deadline) -> ProductList:
        """The group's sealed products."""

    @abstractmethod
    def list_prices(self, group_id: str, deadline: Deadline) -> dict[str, SealedPrice]:
        """Current prices by product ID, for everything in the group."""
