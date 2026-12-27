"""Matching searched words against set names. It knows nothing of any provider."""

from collections.abc import Iterable
import unicodedata

MAX_SETS = 10


def words(text: str) -> frozenset[str]:
    """Whole words, ignoring case, accents and punctuation; "McDonald's" is one word.

    "and" is left out, so that it counts the same as "&".
    """
    decomposed = unicodedata.normalize("NFKD", text).casefold()
    return frozenset("".join(
        c if c.isalnum() else " " for c in decomposed
        if not unicodedata.combining(c) and c not in "'’‘").split()) - {"and"}


def match_sets(text: str | None, sets: Iterable[tuple]) -> tuple[list[str], bool]:
    """Keys of at most ``MAX_SETS`` (key, name, order[, series]) sets matching ``text``.

    A set matches when its name holds every word of ``text``, or when its whole name
    was typed and every other word is in its series name. A set whose whole name was
    typed, with or without series words, comes first, then the newest (highest order).
    The second value says that more sets matched.
    """
    wanted = words(text or "")
    if not wanted:
        return [], False
    found = []
    for key, name, order, *series in sets:
        named = words(name)
        by_series = bool(named) and named < wanted and wanted - named <= words(
            (series[0] if series else None) or "")
        if wanted <= named or by_series:
            found.append((not (by_series or wanted == named), -order, key))
    found.sort()
    return [key for *_, key in found[:MAX_SETS]], len(found) > MAX_SETS
