"""Searching by a set's name finds its cards, after the cards named so."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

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

class LongerNameTests(unittest.TestCase):
    sets = [("base", "Sword & Shield", 3, "Sword & Shield"),
            ("rebel", "Rebel Clash", 4, "Sword & Shield"),
            ("evo", "Evolutions", 2, "XY"), ("xy", "XY", 1, "XY"),
            ("dragon", "Dragon", 0, "EX"), ("new", "Prismatic Evolutions", 9, None),
            ("bw", "Black and White", 5, "Black & White"), ("and", "&", 6, "XY")]

    def found(self, text):
        return match_sets(text, self.sets)[0]

    def test_and_counts_as_the_ampersand(self):
        for text in ("sword and shield", "Sword & Shield", "sword shield"):
            self.assertEqual(self.found(text), ["base"])
        for text in ("black and white", "black & white"):
            self.assertEqual(self.found(text), ["bw"])
        for text in ("and", "&", "and & AND"):
            self.assertEqual(self.found(text), [])

    def test_series_words_join_a_wholly_typed_name(self):
        self.assertEqual(self.found("XY Evolutions"), ["evo"])
        self.assertEqual(self.found("EX Dragon"), ["dragon"])
        self.assertEqual(self.found("sword and shield rebel clash"), ["rebel"])
        # A series alone brings in only a set that is named so itself.
        self.assertEqual(self.found("XY"), ["xy"])
        # Part of a name, a word outside the series, or no series: no match.
        self.assertEqual(self.found("xy clash"), [])
        self.assertEqual(self.found("xy evolutions promo"), [])
        self.assertEqual(self.found("xy prismatic evolutions"), [])

    def test_a_series_match_ranks_as_a_wholly_typed_name(self):
        sets = [("part", "XY Evolutions Extra", 9), ("evo", "Evolutions", 1, "XY")]
        self.assertEqual(match_sets("xy evolutions", sets), (["evo", "part"], False))


class SeriesSearchTests(SetNameTestCase):
    sets = (("old1", "Evolutions"), ("new2", "Flashfire"))

    def setUp(self):
        super().setUp()
        self.tcgdex.matches = [card("old1", 1), card("new2", 1)]

    def test_saved_series_names_are_used_without_asking_for_them(self):
        self.get("/cards?q=base+evolutions")  # No series saved yet.
        self.assertEqual(self.asked(), [("like:base evolutions", None)])
        self.get("/cards/sets")
        calls = len(self.tcgdex.calls)
        result = self.search("q=base+evolutions")
        self.assertEqual(self.shown(result), [("Evolutions", "1")])
        self.assertEqual(len(self.tcgdex.calls), calls + 1)  # Only the set's cards.
        self.assertEqual(self.search("q=base")["total"], 0)

    def test_saved_cards_follow_the_series_rule_too(self):
        self.get("/cards/sets")
        self.search("q=evolutions")
        with Session(self.engine) as session:
            session.query(CardApiCache).filter(CardApiCache.key.startswith("search:")).delete()
            session.commit()
        self.tcgdex.fail = 500
        self.assertEqual(self.shown(self.search("q=base+evolutions")), [("Evolutions", "1")])


class ClockTestCase(SetNameTestCase):
    """A clock moved by the answers, so that no test waits for them."""

    def setUp(self):
        super().setUp()
        self.tcgdex.matches = [card(set_id, 1) for set_id, _ in self.sets]
        self.get("/cards/sets")
        self.now, self.delays, taken = 0.0, {}, threading.local()
        original = self.tcgdex.handler

        def answer(request):
            asked = parse_qs(urlsplit(str(request.url)).query).get("set.id", [""])[0]
            taken.seconds = self.delay(asked.removeprefix("eq:") or "name")
            return original(request)

        async def wait_for(call, timeout):
            result = await call
            self.now += min(taken.seconds, timeout)
            if taken.seconds > timeout:
                raise TimeoutError
            return result

        self.tcgdex.handler = answer
        for target, value in (
            ("app.cards.types.monotonic", lambda: self.now),
            ("app.cards.gateway.asyncio", SimpleNamespace(
                run=asyncio.run, wait_for=wait_for, TimeoutError=asyncio.TimeoutError)),
        ):
            replaced = patch(target, value)
            replaced.start()
            self.addCleanup(replaced.stop)

    def delay(self, asked):
        return self.delays.get(asked, 0)

    def sets_asked(self, start=0):
        return [set_id.removeprefix("eq:") for _, set_id in self.asked()[start:] if set_id]

    def names(self, result):
        return [c["set_name"].removeprefix("Promo ") for c in result["cards"]]

    def forget_searches(self):
        with Session(self.engine) as session:
            session.query(CardApiCache).filter(CardApiCache.key.startswith("search:")).delete()
            session.commit()


class SlowSetTests(ClockTestCase):
    """A set that ran out of time is asked after the others; no set has a time limit."""

    sets = tuple((f"p{n}", f"Promo {n}") for n in range(10))  # p9 is ranked first.
    ranked = [f"p{n}" for n in range(9, -1, -1)]

    def test_one_hanging_set_of_ten_hides_the_others_only_once(self):
        self.delays = {"p9": 60}
        first = self.search("q=promo")
        self.assertEqual((first["cards"], first["incomplete"]), ([], True))
        self.assertEqual(self.sets_asked(), ["p9"])
        start = len(self.asked())
        second = self.search("q=promo")
        self.assertEqual((self.names(second), second["incomplete"]), (list("876543210"), True))
        # The sets that had no time left the first time were not called slow.
        self.assertEqual(self.sets_asked(start), self.ranked[1:] + ["p9"])
        self.assertFalse(app.state.card_gateway.paused())

    def test_loading_a_set_gives_it_back_its_place(self):
        self.delays = {"p9": 60}
        self.search("q=promo")
        self.delays = {}
        self.assertEqual(self.names(self.search("q=promo")), list("9876543210"))
        self.forget_searches()
        start = len(self.asked())
        self.search("q=promo")
        self.assertEqual(self.sets_asked(start), self.ranked)

    def test_another_failure_does_not_move_a_set(self):
        self.broken = {"p9"}
        self.search("q=promo")
        self.broken = set()
        self.forget_searches()
        start = len(self.asked())
        self.search("q=promo")
        self.assertEqual(self.sets_asked(start), self.ranked)


class WorkingSlowSetTests(ClockTestCase):
    """As many searches as with no rule about slow sets, and never a pause."""

    sets = tuple((f"p{n}", f"Promo {n}") for n in range(4))

    def assert_loaded_by_search(self, number):
        for search in range(1, number + 1):
            result = self.search("q=promo")
            self.assertEqual(result["incomplete"], search < number, search)
            self.assertFalse(app.state.card_gateway.paused())
        self.assertEqual(self.names(result), list("3210"))

    def test_four_sets_of_three_seconds(self):
        self.delays = {f"p{n}": 3 for n in range(4)}
        self.assert_loaded_by_search(2)

    def test_two_sets_of_six_seconds(self):
        self.delays = {"p3": 6, "p2": 6}
        self.assert_loaded_by_search(2)

    def test_one_set_of_eight_seconds_loads_at_once(self):
        self.delays = {"p3": 8}
        self.assert_loaded_by_search(1)


class JoinedCallTests(ClockTestCase):
    """A set filter during a search shares the search's call, as before."""

    sets = (("p0", "Promo 0"), ("p1", "Promo 1"))

    def make_engine(self):
        folder = tempfile.TemporaryDirectory()  # Threads need their own connections.
        self.addCleanup(folder.cleanup)
        return create_engine(f"sqlite+pysqlite:///{folder.name}/cards.db",
                             connect_args={"check_same_thread": False, "timeout": 20},
                             poolclass=NullPool)

    def delay(self, asked):
        if asked != "p1":
            return 0
        self.calls_for_p1 += 1
        self.started.set()
        flights = app.state.card_flights
        until = time.time() + 5
        while not any(f.users == 2 for f in list(flights._flights.values())):
            assert time.time() < until, "The filter did not join"
            time.sleep(0.001)
        return 8

    def test_the_filter_gets_the_searchs_answer(self):
        set_id = next(s["id"] for s in self.get("/cards/sets")["sets"] if s["name"] == "Promo 1")
        self.calls_for_p1, self.started = 0, threading.Event()
        clients = [self.make_client() for _ in range(2)]
        with ThreadPoolExecutor(2) as pool:
            search = pool.submit(clients[0].get, "/cards?q=promo")
            self.assertTrue(self.started.wait(5))
            chosen = pool.submit(clients[1].get, f"/cards?set={set_id}")
            answers = [search.result(10), chosen.result(10)]
        self.assertEqual([a.status_code for a in answers], [200, 200])
        self.assertEqual([self.names(a.json()) for a in answers], [["1", "0"], ["1"]])
        self.assertEqual(self.calls_for_p1, 1)

if __name__ == "__main__":
    unittest.main()
