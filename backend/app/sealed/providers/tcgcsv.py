"""TCGCSV adapter: a daily copy of TCGplayer data. No key or account.

Every URL, field name and quirk of the source stays in this module.
"""

from dataclasses import replace
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
import re

from app.cards.gateway import ProviderGateway
from app.cards.types import Deadline, ProviderResponseError
from app.sealed.provider import SealedProvider
from app.sealed.types import (
    CardInfo, ProductList, SealedGroup, SealedPrice, SealedProductInfo, is_accessory,
)

BASE = "https://tcgcsv.com"
GROUPS = f"{BASE}/tcgplayer/3/groups"  # Category 3 is Pokémon.
PRICE_SOURCE = "tcgplayer"
_PREFIX = re.compile(r"^[A-Za-z0-9.&]{1,8}:\s+")  # Such as "SWSH09: ".
_MAX_PRICE = Decimal("9999999999.99")

# Groups whose cards the card sets know by another name. Card prices are still only
# linked when number and name agree too.
_SET_NAMES = {
    "SV01: Scarlet & Violet Base Set": "Scarlet & Violet",
    "SWSH01: Sword & Shield Base Set": "Sword & Shield",
    "SM Base Set": "Sun & Moon",
    "XY Base Set": "XY",
    "SV: Scarlet & Violet 151": "151",
    "Expedition": "Expedition Base Set",
    "Rumble": "Pokémon Rumble",
    "Legendary Treasures: Radiant Collection": "Radiant Collection",
    "ME: 30th Celebration Classic Collection": "30th Classic Collection",
    "SVE: Scarlet & Violet Energies": "Scarlet & Violet Energy",
    "MEE: Mega Evolution Energies": "Mega Evolution Energy",
    "McDonald's 25th Anniversary Promos": "McDonald's Collection 2021",
    "WoTC Promo": "Wizards Black Star Promos",
    "Nintendo Promos": "Nintendo Black Star Promos",
    "Diamond and Pearl Promos": "DP Black Star Promos",
    "HGSS Promos": "HGSS Black Star Promos",
    "Black and White Promos": "BW Black Star Promos",
    "XY Promos": "XY Black Star Promos",
    "SM Promos": "SM Black Star Promos",
    "SWSH: Sword & Shield Promo Cards": "SWSH Black Star Promos",
    "SV: Scarlet & Violet Promo Cards": "SVP Black Star Promos",
    "ME: Mega Evolution Promo": "MEP Black Star Promos",
}
_SERIES_PREFIX = re.compile(r"^(?:XY|SM) - |^EX (?!Trainer Kit|Battle Stadium)")
_MCDONALDS = re.compile(r"^McDonald's Promos (\d{4})$")


def _card_set_name(name: str) -> str:
    if name in _SET_NAMES:
        return _SET_NAMES[name]
    mcdonalds = _MCDONALDS.match(name)
    if mcdonalds:
        return f"McDonald's Collection {mcdonalds[1]}"
    return _SERIES_PREFIX.sub("", _PREFIX.sub("", name)) or name


def _require(condition: bool) -> None:
    if not condition:
        raise ProviderResponseError("Unexpected answer")


def _rows(body: object) -> list[dict]:
    _require(isinstance(body, dict) and body.get("success") is True)
    results = body.get("results")
    _require(isinstance(results, list) and all(isinstance(row, dict) for row in results))
    return results


def _number(value: object) -> str:
    _require(type(value) is int and value > 0)
    return str(value)


def _text(value: object, limit: int = 255) -> str:
    _require(isinstance(value, str))
    text = " ".join(value.replace("\x00", "").split())
    _require(bool(text))
    return text[:limit]


def _money(value: object) -> Decimal | None:
    """A positive price in cents; anything else means there is no price."""
    if type(value) not in (int, Decimal) or not 0 < value <= _MAX_PRICE:
        return None
    return Decimal(value).quantize(Decimal("0.01"), ROUND_HALF_UP) or None


def _date(value: object) -> date | None:
    try:
        return date.fromisoformat(value[:10])
    except (TypeError, ValueError):
        return None


class TCGCSVProvider(SealedProvider):
    def __init__(self, gateway: ProviderGateway) -> None:
        self.gateway = gateway

    def last_updated(self, deadline: Deadline) -> datetime:
        text = self.gateway.get_text(f"{BASE}/last-updated.txt", deadline).strip()
        try:
            return datetime.strptime(text, "%Y-%m-%dT%H:%M:%S%z")
        except ValueError:
            raise ProviderResponseError("Unexpected answer") from None

    def list_groups(self, deadline: Deadline) -> tuple[SealedGroup, ...]:
        groups = []
        for row in _rows(self.gateway.get_json(GROUPS, deadline)):
            name = _text(row.get("name"))
            modified = row.get("modifiedOn")
            groups.append(SealedGroup(
                _number(row.get("groupId")), name, _PREFIX.sub("", name) or name,
                # Supplemental groups can carry today's date, which would put them first.
                None if row.get("isSupplemental") else _date(row.get("publishedOn")),
                modified[:40] if isinstance(modified, str) else "", _card_set_name(name)))
        return tuple(groups)

    def list_products(self, group_id: str, deadline: Deadline) -> ProductList:
        rows = _rows(self._get(group_id, "products", deadline))
        sealed, cards = [], []
        for row in rows:
            external_id = _number(row.get("productId"))
            _require(_number(row.get("groupId")) == group_id)
            name = _text(row.get("name"))
            extra = row.get("extendedData")
            _require(isinstance(extra, list) and all(isinstance(e, dict) for e in extra))
            # Single cards carry a card number, a rarity or both.
            if {e.get("name") for e in extra} & {"Number", "Rarity"}:
                number = next((e.get("value") for e in extra if e.get("name") == "Number"), None)
                if isinstance(number, str) and number.strip():
                    cards.append(CardInfo(external_id, number.strip()[:50], name))
                continue
            if is_accessory(name):
                continue
            image = row.get("imageUrl")
            if not (isinstance(image, str) and image.startswith("https://") and len(image) <= 500):
                image = None
            sealed.append(SealedProductInfo(external_id, name, image))
        return ProductList(len(rows), tuple(sealed), tuple(cards))

    def list_prices(self, group_id: str, deadline: Deadline) -> dict[str, SealedPrice]:
        rows = _rows(self._get(group_id, "prices", deadline))
        _require(all("marketPrice" in row for row in rows))
        prices: dict[str, SealedPrice] = {}
        markets: dict[str, list[Decimal]] = {}  # A card has a row per version.
        # A sealed product has one row. Should there be more, "Normal" wins.
        for row in sorted(rows, key=lambda row: row.get("subTypeName") == "Normal"):
            external_id = _number(row.get("productId"))
            prices[external_id] = SealedPrice(
                PRICE_SOURCE, "USD", _money(row.get("lowPrice")), _money(row.get("midPrice")),
                _money(row.get("highPrice")), _money(row.get("marketPrice")))
            if prices[external_id].market is not None:
                markets.setdefault(external_id, []).append(prices[external_id].market)
        return {external_id: replace(
            price, lowest_market=min(markets.get(external_id, []), default=None),
            versions=len(markets.get(external_id, []))) for external_id, price in prices.items()}

    def _get(self, group_id: str, what: str, deadline: Deadline) -> object:
        _require(group_id.isascii() and group_id.isdigit())
        return self.gateway.get_json(f"{BASE}/tcgplayer/3/{group_id}/{what}", deadline)
