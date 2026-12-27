"""Searching by a set's name finds its cards, after the cards named so."""

from datetime import timedelta
import json
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.cards import service
from app.cards.set_names import match_sets, words
from app.cards.types import CardSummary, SearchPage
from app.main import app
from app.models import CardApiCache
from tests.card_fixtures import CardApiTestCase, SecondProvider, summary


def card(set_id, number, name="Filler"):
    return summary(f"{set_id}-{number}", name, str(number), set_id, "")


class SetNameTestCase(CardApiTestCase):
    """The made-up TCGdex with real name and set filtering. Sets are oldest first."""

    page_size = 24
    sets = (("evo", "Evolutions"), ("flash", "Flashfire"), ("pris", "Prismatic Evolutions"))

    def setUp(self):
        super().setUp()
        self.tcgdex.sets = [{"id": i, "name": n} for i, n in self.sets]
        self.tcgdex.matches = [
            card("evo", 2), card("evo", 1), card("flash", 1),
            card("pris", 1), card("pris", 2, "Evolutions Fan"),
        ]
        self.broken = set()
        self.tcgdex.handler = self.answer

    def answer(self, request):
        asked = parse_qs(urlsplit(str(request.url)).query)
        if request.url.path != "/v2/en/cards":
            return type(self.tcgdex).handler(self.tcgdex, request)
        self.tcgdex.calls.append(str(request.url))
        wanted = asked.get("set.id", [""])[0].removeprefix("eq:")
        names = asked.get("name", [""])[0].removeprefix("like:").casefold()
        if (wanted or "name") in self.broken or self.tcgdex.fail:
            return httpx.Response(500)
        found = [c for c in self.tcgdex.matches
                 if (not wanted or c["id"].rsplit("-", 1)[0] == wanted)
                 and (not names or any(n in c["name"].casefold() for n in names.split("|")))]
        return httpx.Response(200, content=json.dumps(found).encode())

    def search(self, query, expected=200):
        return self.get(f"/cards?{query}", expected)

    def shown(self, result):
        return [(c["set_name"], c["number"]) for c in result["cards"]]

    def asked(self):
        return [(q.get("name", [None])[0], q.get("set.id", [None])[0])
                for q in self.tcgdex.searches()]


class WordTests(unittest.TestCase):
    def test_whole_words_ignore_case_accents_and_punctuation(self):
        names = ["Sword & Shield", "Pokémon GO", "McDonald's Collection 2021", "151", "XY",
                 "Flashfire", "Prismatic Evolutions", "Evolutions"]
        sets = [(name, name, order) for order, name in enumerate(names)]
        for text, expected in (
            ("sword & shield", ["Sword & Shield"]), ("SHIELD sword", ["Sword & Shield"]),
            ("pokemon go", ["Pokémon GO"]), ("mcdonald’s", ["McDonald's Collection 2021"]),
            ("mcdonalds 2021", ["McDonald's Collection 2021"]), ("151", ["151"]),
            ("xy", ["XY"]), ("x", []), ("sw", []), ("fire", []), ("&!", []), ("", []),
            ("evolutions", ["Evolutions", "Prismatic Evolutions"]),
            ("prismatic", ["Prismatic Evolutions"]),
        ):
            with self.subTest(text=text):
                self.assertEqual(match_sets(text, sets), (expected, False))
        self.assertEqual(words("Scarlet—Violet (Promos)"), {"scarlet", "violet", "promos"})

    def test_at_most_ten_sets_newest_first(self):
        sets = [(n, f"Promo {n}", n) for n in range(12)]
        self.assertEqual(match_sets("promo", sets), (list(range(11, 1, -1)), True))


class SetSearchTests(SetNameTestCase):
    def test_name_matches_come_first_then_whole_name_then_newest_each_card_once(self):
        result = self.search("q=evolutions")
        self.assertEqual(self.shown(result), [
            ("Prismatic Evolutions", "2"), ("Evolutions", "1"), ("Evolutions", "2"),
            ("Prismatic Evolutions", "1")])
        self.assertEqual((result["total"], result["has_more"], result["incomplete"]),
                         (4, False, False))
        self.assertNotIn("more_sets", result)
        self.assertEqual(self.asked(), [
            ("like:evolutions", None), (None, "eq:evo"), (None, "eq:pris")])

    def test_a_repeat_and_the_set_filter_share_the_saved_answers(self):
        first = self.search("q=evolutions")
        calls = len(self.tcgdex.calls)
        self.assertEqual(self.search("q=EVOLUTIONS"), first)
        sets = {s["name"]: s["id"] for s in self.get("/cards/sets")["sets"]}
        calls_after_list = len(self.tcgdex.calls)
        self.search(f"set={sets['Prismatic Evolutions']}")
        self.assertEqual(len(self.tcgdex.calls), calls_after_list)
        self.assertEqual(calls_after_list - calls, 2)  # The series lookup of the set list.
        # The other way round: a set already filtered costs the search nothing more.
        self.search(f"set={sets['Flashfire']}")
        searches = len(self.tcgdex.searches())
        self.search("q=flashfire")
        self.assertEqual(self.asked()[searches:], [("like:flashfire", None)])

    def test_text_matching_no_set_is_asked_and_answered_as_before(self):
        result = self.search("q=filler")
        self.assertEqual(self.asked(), [("like:filler", None)])
        self.assertEqual(set(result), {"cards", "page", "page_size", "total", "has_more",
                                       "stale", "incomplete", "data_source"})
        identity = json.dumps(["filler", None, None, None, None])
        with Session(self.engine) as session:
            keys = session.scalars(select(CardApiCache.key).where(
                CardApiCache.key.startswith("search:"))).all()
        self.assertEqual(keys, ["search:" + service.sha256(identity.encode()).hexdigest()])

    def test_pages_neither_repeat_nor_miss_a_card(self):
        with patch.dict("os.environ", {"CARD_API_PAGE_SIZE": "1"}):
            pages = [self.search(f"q=evolutions&page={n}") for n in range(1, 6)]
        self.assertEqual([self.shown(p) for p in pages[:4]], [
            [("Prismatic Evolutions", "2")], [("Evolutions", "1")], [("Evolutions", "2")],
            [("Prismatic Evolutions", "1")]])
        self.assertEqual([(p["total"], p["has_more"]) for p in pages],
                         [(4, True)] * 3 + [(4, False)] * 2)
        self.assertEqual(pages[4]["cards"], [])
        self.assertEqual(len(self.tcgdex.searches()), 3)

    def test_filters_narrow_set_cards_and_a_chosen_set_is_the_only_one(self):
        sets = {s["name"]: s["id"] for s in self.get("/cards/sets")["sets"]}
        self.search("q=evolutions&rarity=Rare")
        self.assertEqual([q.get("rarity") for q in self.tcgdex.searches()], [["eq:Rare"]] * 3)
        before = len(self.tcgdex.searches())
        result = self.search(f"q=evolutions&set={sets['Evolutions']}")
        self.assertEqual(self.shown(result), [("Evolutions", "1"), ("Evolutions", "2")])
        self.assertEqual(self.asked()[before:], [
            ("like:evolutions", "eq:evo"), (None, "eq:evo")])
        self.assertEqual(self.search(f"q=prismatic&set={sets['Evolutions']}")["total"], 0)

    def test_one_failed_set_keeps_the_rest_and_an_old_answer_is_stale(self):
        self.broken = {"pris"}
        result = self.search("q=evolutions")
        self.assertEqual((self.shown(result), result["incomplete"], result["total"]), (
            [("Prismatic Evolutions", "2"), ("Evolutions", "1"), ("Evolutions", "2")], True, 3))
        self.broken = set()
        self.assertEqual(self.search("q=evolutions")["total"], 4)
        self.age(CardApiCache, expires_at=timedelta(hours=25))
        self.broken = {"pris", "evo", "name"}
        app.state.card_gateway = type(app.state.card_gateway)()
        result = self.search("q=evolutions")
        self.assertEqual((result["total"], result["stale"]), (4, True))

    def test_saved_cards_are_found_by_set_name_when_the_provider_is_down(self):
        self.search("q=evolutions")
        self.age(CardApiCache, expires_at=timedelta(days=30))
        with Session(self.engine) as session:
            session.query(CardApiCache).filter(CardApiCache.key.startswith("search:")).delete()
            session.commit()
        self.tcgdex.fail = 500
        result = self.search("q=evolutions")
        self.assertEqual(self.shown(result), [
            ("Prismatic Evolutions", "2"), ("Evolutions", "1"), ("Evolutions", "2"),
            ("Prismatic Evolutions", "1")])
        self.assertEqual((result["incomplete"], result["total"]), (True, 4))
        self.search("q=flashfire", 503)  # Nothing of it was saved.

    def test_every_set_failing_with_nothing_else_is_marked_incomplete(self):
        self.broken = {"flash"}
        result = self.search("q=flashfire")
        self.assertEqual((result["cards"], result["incomplete"]), ([], True))

    def test_no_transaction_is_open_while_the_provider_is_asked(self):
        open_now, seen = [], []
        event.listen(self.engine, "begin", lambda connection: open_now.append(1))
        for name in ("commit", "rollback"):
            event.listen(self.engine, name, lambda connection: open_now.clear())
        original = self.tcgdex.handler
        self.tcgdex.handler = lambda request: (seen.append(len(open_now)), original(request))[1]
        self.search("q=evolutions")
        self.assertEqual(set(seen), {0})


class ManySetTests(SetNameTestCase):
    sets = tuple((f"p{n}", f"Promo {n}") for n in range(12))

    def test_ten_sets_are_searched_and_more_are_reported(self):
        self.tcgdex.matches = [card(f"p{n}", 1) for n in range(12)]
        result = self.search("q=promo")
        self.assertEqual((result["more_sets"], result["total"], len(result["cards"])), (True, 10, 10))
        self.assertEqual(len(self.tcgdex.searches()), 11)

    def test_the_request_limit_leaves_the_result_incomplete(self):
        self.tcgdex.matches = [card(f"p{n}", 1) for n in range(12)]
        self.get("/cards/sets")
        with patch.dict("os.environ", {"CARD_API_CALLS_PER_MINUTE": "12"}):
            made = len(self.tcgdex.calls)
            result = self.search("q=promo")
        self.assertTrue(result["incomplete"])
        self.assertLessEqual(len(self.tcgdex.calls), 12)
        self.assertGreater(result["total"], 0)
        self.assertLess(len(self.tcgdex.calls) - made, 11)


class CursorProvider(SecondProvider):
    """Cursor paging, no totals, and text that filters."""

    def __init__(self):
        super().__init__()
        other = [CardSummary("uuid:n", "New Friend", "9", "SET:OLD", "Old Set")]
        self.cards = self.cards + other

    def search(self, query, catalog, cursor, deadline):
        self._call("search", query, cursor)
        matches = [c for c in self.cards
                   if (not query.set_external_id or c.set_external_id == query.set_external_id)
                   and (not query.text or query.text.casefold() in c.name.casefold())]
        start = int(cursor or 0)
        return SearchPage(tuple(matches[start:start + 2]),
                          next_cursor=str(start + 2) if start + 2 < len(matches) else None)


class CursorSetTests(CardApiTestCase):
    def test_cursor_paging_without_totals_until_every_page_is_loaded(self):
        provider = CursorProvider()
        with patch("app.api.routes.cards.configured_provider",
                   return_value=("second", provider)):
            pages = [self.get(f"/cards?q=new&page={n}") for n in (1, 2, 3)]
        self.assertEqual([c["name"] for p in pages for c in p["cards"]],
                         ["New Friend", *(f"Testmon {n}" for n in range(1, 6))])
        self.assertEqual([(p["total"], p["has_more"]) for p in pages],
                         [(None, True), (6, True), (6, False)])


if __name__ == "__main__":
    unittest.main()
