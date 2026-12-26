"""TCGdex adapter (https://tcgdex.dev). All of its URLs, fields and quirks stay here.

Responses are untrusted: every value is type, length and range checked.
"""

from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
from itertools import product
import re
from urllib.parse import quote, urlencode

from app.cards.gateway import MAX_CONCURRENT_CALLS, ProviderGateway
from app.cards.provider import CardProvider
from app.cards.types import (
    CARD_TYPES, POKEMON_TYPES, CardDetail, CardPrice, CardSummary, Deadline,
    FilterChoices, ProviderResponseError, ProviderSet, SearchPage, SearchQuery,
    SetCatalog,
)

BASE_URL = "https://api.tcgdex.net/v2/en"
IMAGE_HOST = "https://assets.tcgdex.net/"
# Digital-only Pokemon TCG Pocket cards are mixed into the physical card data.
DIGITAL_SERIES = "tcgp"
# Rarities used only by Pocket, plus the placeholder some old cards carry.
HIDDEN_RARITIES = frozenset({
    "One Diamond", "Two Diamond", "Three Diamond", "Four Diamond", "One Star",
    "Two Star", "Three Star", "Crown", "One Shiny", "Two Shiny", "None",
})
# Characters the server reads as operators; there is no escape syntax.
OPERATORS = "|,*"
PRICE_FIELDS = (("low", "lowPrice"), ("mid", "midPrice"), ("high", "highPrice"),
                ("market", "marketPrice"))


def _text(value: object, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = "".join(c for c in value if c.isprintable()).strip()
    return cleaned if cleaned and len(cleaned) <= limit else None


def _required(value: object, limit: int) -> str:
    text = _text(value, limit)
    if text is None:
        raise ProviderResponseError("Missing or invalid field")
    return text


def _list(value: object) -> list:
    if not isinstance(value, list):
        raise ProviderResponseError("Expected a list")
    return value


def _object(value: object) -> dict:
    if not isinstance(value, dict):
        raise ProviderResponseError("Expected an object")
    return value


def _images(base: object) -> tuple[str | None, str | None]:
    base = _text(base, 500)
    if base is None or not base.startswith(IMAGE_HOST):
        return None, None
    return f"{base}/low.webp", f"{base}/high.webp"


def _price(value: object) -> Decimal | None:
    """A missing, zero or unusable price is None, never zero."""
    if isinstance(value, bool) or not isinstance(value, (int, Decimal)):
        return None
    amount = Decimal(value)
    if not amount.is_finite() or not 0 < amount < Decimal("10000000000"):
        return None
    return amount.quantize(Decimal("0.01")) or None


def _timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _printing(name: str) -> str:
    """Translate a TCGplayer printing name into the app's lowercase, hyphenated form.

    ``reverse-holofoil`` and ``reverseHolofoil`` both become ``reverse-holofoil``.
    """
    return re.sub(r"[\s_-]+", "-", re.sub(r"(?<=[a-z])(?=[A-Z])", "-", name)).lower()


def _prices(pricing: object) -> tuple[CardPrice, ...]:
    """TCGplayer USD only; each nested object is one printing."""
    market = pricing.get("tcgplayer") if isinstance(pricing, dict) else None
    if not isinstance(market, dict) or market.get("unit") != "USD":
        return ()
    updated = _timestamp(market.get("updated"))
    prices = {}  # One per app name, so two spellings cannot collide when saved.
    for printing, values in market.items():
        name = _text(printing, 100)
        if name is None or not isinstance(values, dict):
            continue
        amounts = {field: _price(values.get(key)) for field, key in PRICE_FIELDS}
        if any(amount is not None for amount in amounts.values()):
            app_name = _printing(name)
            prices.setdefault(app_name, CardPrice(
                "tcgplayer", "USD", app_name, updated_at=updated, **amounts))
    return tuple(prices.values())


def _name_alternatives(text: str) -> list[str]:
    """Neutralize operator characters, then cover both apostrophes and Poke/Poké."""
    cleaned = " ".join(text.translate(str.maketrans(OPERATORS, " " * len(OPERATORS))).split())
    if not cleaned:
        return []
    apostrophes = [cleaned.replace("’", "'"), cleaned.replace("'", "’")]
    accents = ("e", "é")
    return list(dict.fromkeys(
        re.sub("(?i)(pok)[eé]", lambda match: match[1] + accent, variant)
        for variant, accent in product(apostrophes, accents)
    ))


def _number_key(number: str) -> tuple:
    prefix, digits, rest = re.match(r"(\D*)(\d*)(.*)", number).groups()
    return prefix, int(digits[:12] or 0), rest


class TCGdexProvider(CardProvider):
    display_name = "TCGdex"  # Shown to users beside this provider's data.

    def __init__(self, gateway: ProviderGateway) -> None:
        self._gateway = gateway

    def _get(self, path: str, deadline: Deadline, filters: dict[str, str] | None = None) -> object:
        query = "?" + urlencode(filters, quote_via=quote, safe=":") if filters else ""
        return self._gateway.get_json(BASE_URL + path + query, deadline)

    def search(self, query: SearchQuery, catalog: SetCatalog, cursor: str | None,
               deadline: Deadline) -> SearchPage:
        """The whole match list arrives at once, so there is never a next cursor."""
        filters = {}
        if query.text:
            names = _name_alternatives(query.text)
            if not names:
                return SearchPage((), total=0)
            filters["name"] = "like:" + "|".join(names)
        for field, value in (("set.id", query.set_external_id), ("rarity", query.rarity),
                             ("category", query.card_type), ("types", query.pokemon_type)):
            if value:
                if any(c in value for c in OPERATORS):
                    return SearchPage((), total=0)
                filters[field] = "eq:" + value

        sets = {item.external_id: item for item in catalog.sets}
        found = []
        for raw in _list(self._get("/cards", deadline, filters)):
            item = _object(raw)
            external_id = _text(item.get("id"), 100)
            name = _text(item.get("name"), 255)
            number = _text(item.get("localId"), 50)
            if not (external_id and name and number):
                continue
            # Card IDs are "<set id>-<number>". Cards from sets we do not show are dropped.
            suffix = "-" + number
            set_id = external_id[:-len(suffix)] if external_id.endswith(suffix) else (
                external_id.rpartition("-")[0])
            card_set = sets.get(set_id)
            if card_set is None:
                continue
            image, large = _images(item.get("image"))
            found.append((card_set.order, CardSummary(
                external_id, name, number, set_id, card_set.name, image, large)))
        found.sort(key=lambda row: (-row[0], _number_key(row[1].number), row[1].external_id))
        cards = tuple(card for _, card in found)
        return SearchPage(cards, total=len(cards))

    def get_card(self, external_id: str, deadline: Deadline) -> CardDetail:
        # IDs can contain "%", "!" or "?", so encode everything.
        data = _object(self._get("/cards/" + quote(external_id, safe=""), deadline))
        # An unknown ID is also tried as a name, which can return a different card.
        if data.get("id") != external_id:
            raise ProviderResponseError("A different card was returned")
        card_set = _object(data.get("set"))
        image, large = _images(data.get("image"))
        rarity = _text(data.get("rarity"), 100)
        hp = data.get("hp")
        types = data.get("types")
        category = data.get("category")
        return CardDetail(
            CardSummary(
                external_id, _required(data.get("name"), 255), _required(data.get("localId"), 50),
                _required(card_set.get("id"), 100), _required(card_set.get("name"), 255),
                image, large,
            ),
            card_type=category if category in CARD_TYPES else None,
            pokemon_types=tuple(t for t in POKEMON_TYPES if isinstance(types, list) and t in types),
            rarity=None if rarity == "None" else rarity,
            hp=hp if type(hp) is int and 0 <= hp <= 10000 else None,
            artist=_text(data.get("illustrator"), 255),
            prices=_prices(data.get("pricing")),
        )

    def _series_sets(self, series_id: str, deadline: Deadline) -> tuple[str, list[str]]:
        data = _object(self._get("/series/" + quote(series_id, safe=""), deadline))
        ids = [_required(_object(item).get("id"), 100) for item in _list(data.get("sets"))]
        return _required(data.get("name"), 255), ids

    def list_sets(self, deadline: Deadline) -> SetCatalog:
        # Both calls must succeed: without the Pocket list, sets cannot be filtered.
        digital = set(self._series_sets(DIGITAL_SERIES, deadline)[1])
        if not digital:
            raise ProviderResponseError("Empty digital set list")
        sets = []
        for order, raw in enumerate(_list(self._get("/sets", deadline))):  # Oldest first.
            item = _object(raw)
            external_id = _required(item.get("id"), 100)
            if external_id not in digital:
                sets.append(ProviderSet(external_id, _required(item.get("name"), 255), order))
        return SetCatalog(tuple(sets))

    def list_series(self, deadline: Deadline) -> dict[str, str]:
        ids: Iterable[str] = [
            _required(_object(item).get("id"), 100)
            for item in _list(self._get("/series", deadline))
        ]
        ids = [series_id for series_id in ids if series_id != DIGITAL_SERIES]
        if len(ids) > 100:
            raise ProviderResponseError("Too many series")
        with ThreadPoolExecutor(max_workers=MAX_CONCURRENT_CALLS) as executor:
            series = list(executor.map(lambda i: self._series_sets(i, deadline), ids))
        return {set_id: name for name, set_ids in series for set_id in set_ids}

    def list_filters(self, deadline: Deadline) -> FilterChoices:
        values = (_text(item, 100) for item in _list(self._get("/rarities", deadline)))
        return FilterChoices(tuple(sorted(
            {value for value in values if value and value not in HIDDEN_RARITIES},
            key=str.casefold,
        )))
