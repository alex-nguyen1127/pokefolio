"""Registration: ``CARD_API_PROVIDER`` picks the adapter. Add new providers here."""

import os

from app.cards.gateway import ProviderGateway
from app.cards.provider import CardProvider
from app.cards.providers.tcgdex import TCGdexProvider
from app.cards.types import ProviderConfigurationError

DEFAULT_PROVIDER = "tcgdex"
# Setting value -> (name shown to users, factory taking the shared gateway).
PROVIDERS = {"tcgdex": (TCGdexProvider.display_name, TCGdexProvider)}


def configured_provider(gateway: ProviderGateway) -> tuple[str, CardProvider]:
    key = os.getenv("CARD_API_PROVIDER", DEFAULT_PROVIDER)
    if key not in PROVIDERS:
        raise ProviderConfigurationError("Unknown CARD_API_PROVIDER")
    return key, PROVIDERS[key][1](gateway)


def display_name(key: str) -> str:
    return PROVIDERS[key][0] if key in PROVIDERS else key
