"""Matching searched words against set names. It knows nothing of any provider."""

from collections.abc import Iterable
import unicodedata

MAX_SETS = 10


def words(text: str) -> frozenset[str]:
    """Whole words, ignoring case, accents and punctuation; "McDonald's" is one word."""
    decomposed = unicodedata.normalize("NFKD", text).casefold()
    return frozenset("".join(
        c if c.isalnum() else " " for c in decomposed
        if not unicodedata.combining(c) and c not in "'’‘").split())


def match_sets(text: str | None, sets: Iterable[tuple[str, str, int]]) -> tuple[list[str], bool]:
    """Keys of at most ``MAX_SETS`` (key, name, order) sets holding every word of ``text``.

    A set whose whole name was typed comes first, then the newest (highest order).
    The second value says that more sets matched.
    """
    wanted = words(text or "")
    if not wanted:
        return [], False
    found = []
    for key, name, order in sets:
        named = words(name)
        if wanted <= named:
            found.append((wanted != named, -order, key))
    found.sort()
    return [key for *_, key in found[:MAX_SETS]], len(found) > MAX_SETS
