"""The app's own sealed product objects and rules. Providers must speak only these."""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
import re

SEALED_TYPES = (
    "Booster Pack", "Bundle", "Booster Box", "Elite Trainer Box", "Tin", "Blister",
    "Collection", "Deck", "Case", "Other",
)

# Anything that is packs or a boxed product is never taken for an accessory.
_PRODUCT = r"booster|collection|bundle|blister"
_ACCESSORY = re.compile(
    r"\b(sleeves|play ?mats?|deck box(es)?|deck shields?|dice|damage counters?|toploaders?)\b")
# These words also name boxed products, such as a "Binder Collection".
_STORAGE = re.compile(r"\b(binder|portfolio|album|coin)s?\b")
_PRODUCT_OR_BOX = re.compile(_PRODUCT + r"|\bbox\b|\bpacks?\b|\btin\b")

# The first match wins, so the outer packaging is checked before what it holds.
_RULES = (
    ("Case", r"(?<!pencil )\bcase$"),
    ("Bundle", r"\bbundle\b"),
    ("Elite Trainer Box", r"\belite trainer box\b|\betb\b"),
    ("Booster Box", r"\bbooster box\b"),
    ("Blister", r"\bblisters?\b"),
    ("Tin", r"\btins?\b"),
    ("Booster Pack", r"\bbooster pack\b|\bfun pack\b"),
    ("Collection", r"\bcollection\b|\b(ex|v|gx|vmax) box\b|\bcollector'?s? chest\b"),
    ("Deck", r"\bdecks?\b(?! box)"),
)
_TRAILING_NOTES = re.compile(r"(\s*(\([^()]*\)|\[[^\[\]]*\]))+\s*$")


def _words(name: str) -> str:
    return " ".join(name.lower().replace("’", "'").split())


def is_accessory(name: str) -> bool:
    words = _words(name)
    if _ACCESSORY.search(words):
        return not re.search(_PRODUCT, words)
    return bool(_STORAGE.search(words)) and not _PRODUCT_OR_BOX.search(words)


def product_type(name: str) -> str:
    """The type a product's name shows; "Other" when it does not clearly show one."""
    words = _words(name)
    for kind, pattern in _RULES:
        # A case is named at the end, possibly before notes such as "[Gengar]".
        if re.search(pattern, _TRAILING_NOTES.sub("", words) if kind == "Case" else words):
            return kind
    return "Other"


@dataclass(frozen=True)
class SealedGroup:
    """One set as the provider groups its products."""

    external_id: str
    name: str
    set_name: str  # The name without any provider prefix, for matching card sets.
    released_on: date | None
    modified: str  # Changes when the group's product list may have changed.
    card_set_name: str | None = None  # The set its cards are filed under, if not set_name.


@dataclass(frozen=True)
class SealedProductInfo:
    external_id: str
    name: str
    image_url: str | None = None


@dataclass(frozen=True)
class CardInfo:
    """A single card in a product list."""

    external_id: str
    number: str
    name: str


@dataclass(frozen=True)
class ProductList:
    listed: int  # Everything in the answer, so that an empty one can be told apart.
    sealed: tuple[SealedProductInfo, ...]
    cards: tuple[CardInfo, ...] = ()


@dataclass(frozen=True)
class SealedPrice:
    source: str
    currency: str
    low: Decimal | None = None
    mid: Decimal | None = None
    high: Decimal | None = None
    market: Decimal | None = None
    lowest_market: Decimal | None = None  # Among all versions of the product.
    versions: int = 0  # How many of them have a market price.
