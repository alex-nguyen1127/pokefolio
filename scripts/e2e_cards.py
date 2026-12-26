"""Synthetic card provider for the disposable E2E backend. It makes no requests."""

from datetime import datetime, timezone
from decimal import Decimal

from app.cards.provider import CardProvider
from app.cards.types import (
    CardDetail, CardPrice, CardSummary, FilterChoices, ProviderNotFound, ProviderSet,
    SearchPage, SetCatalog,
)

HOST = "https://images.example.test"
NEW, OLD = "E2E:NEW", "E2E:OLD"
SET_NAMES = {NEW: "Synthetic New Set", OLD: "Synthetic Old Set"}


def _card(external_id, name, number, set_id, image="default"):
    url = f"{HOST}/{external_id}.png" if image == "default" else image
    return CardSummary(external_id, name, number, set_id, SET_NAMES[set_id], url, url)


CARDS = tuple(
    [_card(f"test-{n}", f"Testmon {n:02}", str(n), NEW) for n in range(1, 31)] +
    [
        _card("odd-1", "Oddmon Noimage", "1", OLD, None),
        _card("odd-2", "Oddmon Broken", "2", OLD, f"{HOST}/broken.png"),
        _card("odd-3", "Oddmon Elsewhere", "3", OLD, "https://elsewhere.example.test/a.png"),
        _card("odd-4", "Oddmon Unpriced", "4", OLD),
    ]
)


class SyntheticProvider(CardProvider):
    def search(self, query, catalog, cursor, deadline):
        matches = tuple(
            card for card in CARDS
            if (not query.text or query.text.casefold() in card.name.casefold())
            and (not query.set_external_id or card.set_external_id == query.set_external_id)
            and (not query.pokemon_type or query.pokemon_type == _type(card))
            and (not query.rarity or query.rarity == "Sparkly Rare")
            and (not query.card_type or query.card_type == "Pokemon")
        )
        return SearchPage(matches, total=len(matches))

    def get_card(self, external_id, deadline):
        for card in CARDS:
            if card.external_id == external_id:
                prices = () if card.name.endswith("Unpriced") else (CardPrice(
                    "synthmarket", "USD", "reverse-holofoil", low=Decimal("1.25"),
                    high=Decimal("12.00"), market=Decimal("4.50"),
                    updated_at=datetime(2026, 12, 20, 12, tzinfo=timezone.utc)),)
                return CardDetail(card, "Pokemon", (_type(card),), "Sparkly Rare", 90,
                                  "Synthetic Artist", prices)
        raise ProviderNotFound

    def list_sets(self, deadline):
        return SetCatalog((ProviderSet(NEW, SET_NAMES[NEW], 2), ProviderSet(OLD, SET_NAMES[OLD], 1)))

    def list_series(self, deadline):
        return {NEW: "Series Two", OLD: "Series One"}

    def list_filters(self, deadline):
        return FilterChoices(("Sparkly Rare",))


def _type(card):
    return "Water" if card.set_external_id == NEW else "Fire"
