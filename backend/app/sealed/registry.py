"""Registration: ``SEALED_API_PROVIDER`` picks the adapter. Add new providers here."""

import os

from app.cards.gateway import ProviderGateway
from app.cards.types import ProviderConfigurationError
from app.sealed.provider import SealedProvider
from app.sealed.providers.tcgcsv import TCGCSVProvider

DEFAULT_PROVIDER = "tcgcsv"
PROVIDERS = {"tcgcsv": TCGCSVProvider}  # Setting value -> factory taking the gateway.


def provider_key() -> str:
    return os.getenv("SEALED_API_PROVIDER", DEFAULT_PROVIDER)


def configured_sealed_provider(gateway: ProviderGateway) -> tuple[str, SealedProvider]:
    key = provider_key()
    if key not in PROVIDERS:
        raise ProviderConfigurationError("Unknown SEALED_API_PROVIDER")
    return key, PROVIDERS[key](gateway)
