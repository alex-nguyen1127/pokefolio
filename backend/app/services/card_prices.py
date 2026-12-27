"""Linking cards to the daily price list, for search only.

A price is shown only when set, number and name all agree; anything doubtful has
no price. Nothing here knows of any provider.
"""

from collections.abc import Sequence
from decimal import Decimal
import re
import unicodedata

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CardListPrice, CardSet
from app.sealed.registry import provider_key

_BRACKETED = re.compile(r"\s*(\([^()]*\)|\[[^\[\]]*\])\s*$")
_DASHED_NUMBER = re.compile(r"\s+-\s+[A-Za-z]{0,6}\d+[A-Za-z]?(\s*/\s*[A-Za-z]{0,6}\d+)?\s*$")
# Words of a bracketed note that mark another product than the card itself.
_OTHER_PRODUCT = re.compile(r"(?i)pattern|stamp")


def _words(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).casefold().replace("&", " and ")
    text = text.replace("♀", " f").replace("♂", " m")
    return " ".join("".join(
        c if c.isalnum() else " " for c in text
        if not unicodedata.combining(c) and c not in "'’‘δ").split())


def _split(name: str) -> tuple[str, str]:
    """The name without trailing notes and numbers, and the notes."""
    notes = []
    while True:
        bracketed = _BRACKETED.search(name)
        found = bracketed or _DASHED_NUMBER.search(name)
        if not found or not found.start():
            return name, " ".join(notes)
        if bracketed:
            notes.append(bracketed[1])
        name = name[:found.start()]


def name_key(name: str) -> str:
    words = _words(_split(name)[0])
    return words.removeprefix("basic ") if words.endswith(" energy") else words


def number_key(number: str) -> str:
    """"001/131" and "001" are one number; so are "TG01/TG30" and "TG01"."""
    return re.sub(r"(?<!\d)0+(?=\d)", "", number.split("/")[0].strip().upper())


def _choose(name: str, rows: list) -> tuple[Decimal, bool] | None:
    """One number's plain product is the card; pattern and stamped ones never are.

    Where no product is plain, the only other one with that number and name is it.
    """
    same = [row for row in rows if name_key(row.name) == name_key(name)
            and not _OTHER_PRODUCT.search(_split(row.name)[1])]
    plain = [row for row in same if not _split(row.name)[1]] or same
    if len(plain) != 1 or plain[0].price is None:
        return None
    return plain[0].price, plain[0].several


def list_prices(session: Session, cards: Sequence[tuple[str, str, str]]
                ) -> list[tuple[Decimal, bool] | None]:
    """(lowest price, several versions) or None for each (set name, number, name).

    Uses at most three queries, however many cards are asked about.
    """
    nothing = [None] * len(cards)
    if not cards:
        return nothing
    key = provider_key()
    groups: dict[str, set[str]] = {}
    for group_id, set_name in session.execute(
            select(CardListPrice.group_id, CardListPrice.set_name)
            .where(CardListPrice.provider == key).distinct()):
        groups.setdefault(_words(set_name), set()).add(group_id)
    if not groups:
        return nothing
    sets: dict[str, set[str]] = {}
    for set_id, set_name in session.execute(select(CardSet.id, CardSet.name)):
        sets.setdefault(_words(set_name), set()).add(set_id)
    # Two groups or two card sets sharing a name: no link for any of them.
    linked = {}
    for set_name, _, _ in cards:
        words = _words(set_name)
        if len(groups.get(words, ())) == 1 and len(sets.get(words, ())) == 1:
            linked[set_name] = next(iter(groups[words]))
    if not linked:
        return nothing
    rows: dict[tuple[str, str], list] = {}
    for row in session.execute(
            select(CardListPrice.group_id, CardListPrice.number, CardListPrice.name,
                   CardListPrice.price, CardListPrice.several)
            .where(CardListPrice.provider == key,
                   CardListPrice.group_id.in_(set(linked.values())))):
        rows.setdefault((row.group_id, number_key(row.number)), []).append(row)
    return [_choose(name, rows.get((linked.get(set_name), number_key(number)), []))
            for set_name, number, name in cards]
