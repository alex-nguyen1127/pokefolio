"""The one interface every external card API adapter implements."""

from abc import ABC, abstractmethod

from app.cards.types import (
    CardDetail, Deadline, FilterChoices, SearchPage, SearchQuery, SetCatalog,
)


class CardProvider(ABC):
    """Adapters raise only ``ProviderError`` subclasses for expected failures.

    Sets the app must not show are simply left out, and search returns only
    cards from sets in the catalog it is given.
    """

    @abstractmethod
    def search(self, query: SearchQuery, catalog: SetCatalog, cursor: str | None,
               deadline: Deadline) -> SearchPage:
        """Return one page of matches, newest sets first."""

    @abstractmethod
    def get_card(self, external_id: str, deadline: Deadline) -> CardDetail:
        """Return exactly the requested card with its current prices."""

    @abstractmethod
    def list_sets(self, deadline: Deadline) -> SetCatalog:
        """Return every set the app may show."""

    @abstractmethod
    def list_series(self, deadline: Deadline) -> dict[str, str]:
        """Return series names by external set ID. Separate because it may cost more."""

    @abstractmethod
    def list_filters(self, deadline: Deadline) -> FilterChoices:
        """Return the filter values that differ between providers."""
