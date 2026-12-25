"""Card endpoints against disposable SQLite; no provider or PostgreSQL access."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import httpx
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.types import CardSummary
from app.core.config import SESSION_COOKIE_NAME
from app.main import app
from app.models import (
    Card, CardApiCache, CardExternalId, CardPriceRecord, CardSet, Transaction,
)
from card_fixtures import CardApiTestCase

PATHS = ("/cards?q=testmon", "/cards/sets", "/cards/filters", "/cards/some-card")


class CardApiTests(CardApiTestCase):
    def search(self, query="q=testmon"):
        return self.get(f"/cards?{query}")

    def first_card(self):
        return self.search()["cards"][0]["id"]

    def test_authentication_required_before_any_provider_call(self):
        anonymous = self.make_client(authenticated=False)
        bad = self.make_client(authenticated=False)
        bad.cookies.set(SESSION_COOKIE_NAME, "unknown")
        for client in (anonymous, bad):
            for path in PATHS:
                with self.subTest(path=path):
                    self.assertEqual(client.get(path).status_code, 401)
            self.assertEqual(client.get("/cards?page=0").status_code, 401)
        self.assertEqual(self.tcgdex.calls, [])

    def test_search_sorts_newest_first_pages_and_hides_pocket_cards(self):
        first, second = self.search(), self.search("q=testmon&page=2")
        self.assertEqual([(c["set_name"], c["number"]) for c in first["cards"]],
                         [("New Set", "2"), ("New Set", "10")])
        self.assertEqual([(c["set_name"], c["number"]) for c in second["cards"]], [("Old Set", "4")])
        self.assertEqual((first["total"], first["has_more"], first["page"], first["page_size"]),
                         (3, True, 1, 2))
        self.assertEqual((second["has_more"], second["stale"], second["incomplete"]),
                         (False, False, False))
        self.assertIsNone(first["cards"][0]["image_url"])
        self.assertTrue(first["cards"][1]["image_url"].endswith("/10/low.webp"))
        self.assertEqual(self.search("q=testmon&page=9")["cards"], [])

    def test_only_viewed_cards_are_saved_once_with_app_ids(self):
        first = self.search()
        self.assertEqual(self.count(Card), 2)
        self.assertEqual(self.search(), first)
        self.assertEqual(self.count(Card), 2)
        self.search("q=testmon&page=2")
        self.assertEqual(self.count(Card), 3)
        self.assertEqual(self.count(CardExternalId), 3)
        for card in first["cards"]:
            self.assertLessEqual(len(card["id"]), 50)
            self.assertLessEqual(len(card["set_id"]), 50)
        self.assertNotIn("new2-", str(first).replace("assets.tcgdex.net", ""))

    def test_equivalent_and_paged_searches_reuse_one_call(self):
        for query in ("q=testmon", "q=%20TESTMON%20", "q=testmon&page=2", "q=testmon"):
            self.search(query)
        self.assertEqual(len(self.tcgdex.searches()), 1)
        self.age(CardApiCache, expires_at=timedelta(hours=25))
        self.search()
        self.assertEqual(len(self.tcgdex.searches()), 2)

    def test_filters_alone_and_combined(self):
        sets = {item["name"]: item["id"] for item in self.get("/cards/sets")["sets"]}
        for query, expected in (
            (f"set={sets['New Set']}", {"set.id": ["eq:new2"]}),
            ("rarity=Rare", {"rarity": ["eq:Rare"]}),
            ("category=Trainer", {"category": ["eq:Trainer"]}),
            ("type=Fire", {"types": ["eq:Fire"]}),
        ):
            with self.subTest(query=query):
                self.search(query)
                self.assertEqual(self.tcgdex.searches()[-1], expected)
        self.search(f"q=te&set={sets['Old Set']}&rarity=Rare&category=Pokemon&type=Water")
        self.assertEqual(set(self.tcgdex.searches()[-1]),
                         {"name", "set.id", "rarity", "category", "types"})

    def test_invalid_input_is_422_without_provider_calls(self):
        for query in ("", "q=a", "q=%20%20", "set=", "q=te&page=0", "q=te&page=10001",
                      "q=te&page=x", "category=Spell", "type=Shadow", "q=" + "a" * 101,
                      "rarity=" + "a" * 101, "set=" + "a" * 51):
            with self.subTest(query=query):
                self.get(f"/cards?{query}", 422)
        self.assertEqual(self.tcgdex.calls, [])
        self.get("/cards?set=unknown-set", 422)
        for path in ("/cards?set=a%00", "/cards?rarity=a%00", "/cards/a%00"):
            self.get(path, 422)
        self.assertEqual(self.tcgdex.calls, [])

    def test_sets_and_filters_exclude_digital_values_and_are_cached(self):
        sets = self.get("/cards/sets")
        self.assertEqual([(s["name"], s["series"]) for s in sets["sets"]],
                         [("New Set", "Base"), ("Old Set", "Base")])
        self.assertEqual((sets["stale"], sets["incomplete"]), (False, False))
        filters = self.get("/cards/filters")
        self.assertEqual(filters["rarities"], ["common", "Rare"])
        self.assertEqual(filters["categories"], ["Pokemon", "Trainer", "Energy"])
        self.assertEqual(len(filters["types"]), 11)
        calls = len(self.tcgdex.calls)
        self.assertEqual(self.get("/cards/sets"), sets)
        self.assertEqual(self.get("/cards/filters"), filters)
        self.assertEqual(len(self.tcgdex.calls), calls)
        self.age(CardApiCache, expires_at=timedelta(days=8))
        self.tcgdex.fail = 500
        self.assertEqual(self.get("/cards/sets"), sets | {"stale": True})
        self.assertEqual(self.get("/cards/filters"), filters | {"stale": True})

    def test_failed_series_lookup_is_not_repeated_at_once(self):
        original = self.tcgdex.handler
        self.tcgdex.handler = lambda request: (
            httpx.Response(404) if request.url.path.endswith("/series") else original(request))
        with patch.object(self.tcgdex, "calls", []):
            for _ in range(3):
                sets = self.get("/cards/sets")
                self.assertEqual((sets["incomplete"], sets["sets"][0]["series"]), (True, None))
        self.tcgdex.handler = original
        self.assertTrue(self.get("/cards/sets")["incomplete"])
        self.age(CardApiCache, expires_at=timedelta(minutes=6))
        self.assertEqual(self.get("/cards/sets")["sets"][0]["series"], "Base")

    def test_card_details_prices_and_single_daily_refresh(self):
        card_id = self.first_card()
        card = self.get(f"/cards/{card_id}")
        self.assertEqual((card["name"], card["rarity"], card["hp"], card["types"], card["artist"],
                          card["card_type"], card["data_source"], card["stale"]),
                         ("Testmon V", "Rare", 120, ["Fire"], "Test Artist", "Pokemon",
                          "TCGdex", False))
        holo, normal = card["prices"]
        self.assertEqual((holo["printing"], holo["low"], holo["mid"], holo["high"], holo["market"],
                          holo["currency"], holo["source"]),
                         ("holofoil", "1.50", "2.00", "990.00", "1019.67", "USD", "tcgplayer"))
        self.assertEqual((normal["low"], normal["mid"], normal["market"]), (None, None, "0.10"))
        self.assertTrue(holo["updated_at"].startswith("2026-12-25T14:34:05"))
        self.assertNotIn("productId", str(card))
        fetches = self.tcgdex.paths().count("/cards/new2-2")
        self.get(f"/cards/{card_id}")
        self.assertEqual((fetches, self.tcgdex.paths().count("/cards/new2-2")), (1, 1))
        self.age(Card, checked_at=timedelta(hours=25))
        self.tcgdex.cards["new2-2"].pop("pricing")
        self.assertEqual(self.get(f"/cards/{card_id}")["prices"], [])
        self.get(f"/cards/{card_id}")
        self.assertEqual(self.tcgdex.paths().count("/cards/new2-2"), 2)
        self.assertEqual(self.count(CardPriceRecord), 0)

    def test_search_does_not_erase_saved_details(self):
        card_id = self.first_card()
        self.get(f"/cards/{card_id}")
        self.search()
        with Session(self.engine) as session:
            self.assertEqual(session.get(Card, card_id).rarity, "Rare")

    def test_unknown_card_is_404(self):
        self.assertEqual(self.get("/cards/unknown", 404), {"detail": "Card not found"})
        self.get("/cards/" + "a" * 51, 422)
        self.assertEqual(self.tcgdex.calls, [])

    def test_existing_unlinked_card_shows_saved_data_and_keeps_transactions(self):
        with Session(self.engine) as session:
            session.add(Card(id="brs-154", name="Testmon", set_name="Old", card_number="154"))
            session.add(Transaction(user_id=self.user_id, card_id="brs-154", type="BUY",
                                    quantity=2, price_per_unit=Decimal("5.00")))
            session.commit()
        card = self.get("/cards/brs-154")
        self.assertEqual((card["stale"], card["data_source"], card["prices"]), (True, None, []))
        self.assertEqual(self.tcgdex.calls, [])
        self.assertNotIn("brs-154", [c["id"] for c in self.search()["cards"]])
        self.assertEqual(self.get(f"/users/{self.user_id}/holdings"),
                         {"holdings": [{"card_id": "brs-154", "quantity_owned": 2}]})

    def test_saved_card_is_stale_when_refresh_fails(self):
        card_id = self.first_card()
        for failure in (429, 500, httpx.ReadTimeout("test"), 404):
            with self.subTest(failure=failure):
                app.state.card_gateway = type(app.state.card_gateway)()
                self.tcgdex.fail = failure
                card = self.get(f"/cards/{card_id}")
                self.assertEqual((card["name"], card["stale"], card["prices"]),
                                 ("Testmon V", True, []))

    def test_missing_upstream_card_is_asked_once_a_day(self):
        card_id = self.first_card()
        del self.tcgdex.cards["new2-2"]
        for _ in range(2):
            self.assertTrue(self.get(f"/cards/{card_id}")["stale"])
        self.assertEqual(self.tcgdex.paths().count("/cards/new2-2"), 1)

    def test_a_different_returned_card_is_never_saved(self):
        card_id = self.first_card()
        self.tcgdex.cards["new2-2"] = self.tcgdex.cards["old1-4"]
        card = self.get(f"/cards/{card_id}")
        self.assertEqual((card["name"], card["stale"]), ("Testmon V", True))

    def test_expired_search_is_served_stale_when_refresh_fails(self):
        fresh = self.search()
        self.age(CardApiCache, expires_at=timedelta(hours=25))
        self.tcgdex.fail = 500
        self.assertEqual(self.search(), fresh | {"stale": True})

    def test_new_search_falls_back_to_saved_cards(self):
        card_id = self.first_card()
        self.get(f"/cards/{card_id}")
        self.search("q=testmon&page=2")
        set_id = self.get("/cards/sets")["sets"][0]["id"]
        self.tcgdex.fail = 429
        for query in ("q=testm", f"set={set_id}&q=TEST", "rarity=Rare", "type=Fire",
                      "category=Pokemon"):
            with self.subTest(query=query):
                result = self.search(query)
                self.assertTrue(result["incomplete"])
                self.assertFalse(result["stale"])
                self.assertGreaterEqual(result["total"], 1)
        self.assertEqual([c["set_name"] for c in self.search("q=testm")["cards"]],
                         ["New Set", "New Set"])
        for query in ("q=nothing", "q=test%25", "type=Water"):
            with self.subTest(query=query):
                self.assertEqual(self.get(f"/cards?{query}", 503),
                                 {"detail": "Card data is unavailable"})

    def test_nothing_saved_is_a_generic_503(self):
        self.tcgdex.fail = 500
        for path in PATHS[:3]:
            with self.subTest(path=path):
                self.assertEqual(self.get(path, 503), {"detail": "Card data is unavailable"})

    def test_search_fails_without_digital_set_list(self):
        original = self.tcgdex.handler
        self.tcgdex.handler = lambda request: (
            httpx.Response(500) if request.url.path.endswith("/series/tcgp") else original(request))
        self.get("/cards?q=testmon", 503)
        self.assertEqual(self.tcgdex.searches(), [])
        self.assertEqual(self.count(Card), 0)

    def test_bad_settings_disable_only_card_endpoints(self):
        for name, value in (("CARD_API_PROVIDER", "nope"), ("CARD_API_PAGE_SIZE", "0"),
                            ("CARD_API_CALLS_PER_MINUTE", "many")):
            with self.subTest(name=name), patch.dict("os.environ", {name: value}):
                for path in PATHS:
                    self.assertEqual(self.get(path, 503),
                                     {"detail": "Card provider is not configured"})
                self.assertEqual(self.get("/health"), {"status": "ok"})
                self.get("/auth/me")
        self.assertEqual(self.tcgdex.calls, [])

    def test_no_database_transaction_is_open_during_provider_calls(self):
        checked_out = []
        event.listen(self.engine, "checkout", lambda *args: checked_out.append(1))
        event.listen(self.engine, "checkin", lambda *args: checked_out.pop())
        original, seen = self.tcgdex.handler, []
        self.tcgdex.handler = lambda request: (seen.append(len(checked_out)), original(request))[1]
        card_id = self.first_card()
        self.get(f"/cards/{card_id}")
        self.get("/cards/sets")
        self.get("/cards/filters")
        self.assertGreater(len(seen), 5)
        self.assertEqual(set(seen), {0})

    def test_search_cache_is_bounded_and_expired_entries_removed(self):
        with patch.object(storage, "MAX_SEARCH_ENTRIES", 2):
            for query in ("q=aa", "q=bb", "q=cc"):
                self.search(query)
            with Session(self.engine) as session:
                keys = session.scalars(select(CardApiCache.key)).all()
            self.assertEqual(sum(k.startswith("search:") for k in keys), 2)
        self.age(CardApiCache, expires_at=timedelta(days=30))
        self.search("q=dd")
        with Session(self.engine) as session:
            keys = session.scalars(select(CardApiCache.key)).all()
        self.assertEqual(sum(k.startswith("search:") for k in keys), 1)


class SlowSeriesLookupTests(CardApiTestCase):
    """A series lookup longer than one request's time budget, scaled down."""

    def slow_series(self, delay):
        series = [f"s{n}" for n in range(20)]
        original = self.tcgdex.handler

        async def handler(request):
            path = request.url.path.removeprefix("/v2/en")
            if path == "/series":
                self.tcgdex.calls.append(str(request.url))
                return httpx.Response(200, json=[{"id": item} for item in series])
            if path.removeprefix("/series/") in series:
                self.tcgdex.calls.append(str(request.url))
                await asyncio.sleep(delay)
                return httpx.Response(200, json={"name": "Series", "sets": [{"id": "old1"}]})
            return original(request)

        self.tcgdex.handler = handler
        budget = patch("app.cards.service.REQUEST_SECONDS", 0.5)
        budget.start()
        self.addCleanup(budget.stop)

    def test_running_out_of_time_does_not_pause_other_card_calls(self):
        self.slow_series(0.15)
        self.assertTrue(self.get("/cards/sets")["incomplete"])
        self.assertFalse(self.get("/cards?q=testmon")["incomplete"])
        self.assertFalse(self.get("/cards/filters")["incomplete"])

    def test_unanswered_series_calls_still_pause(self):
        self.slow_series(5)
        self.assertTrue(self.get("/cards/sets")["incomplete"])
        calls = len(self.tcgdex.calls)
        self.get("/cards?q=testmon", expected=503)
        self.assertEqual(len(self.tcgdex.calls), calls)


class CardConcurrencyTests(CardApiTestCase):
    """A file database gives each thread its own SQLite connection."""

    def make_engine(self):
        directory = tempfile.TemporaryDirectory(prefix="pokefolio-cards-")
        self.addCleanup(directory.cleanup)
        return create_engine(f"sqlite:///{Path(directory.name) / 'cards.sqlite'}")

    def together(self, count, work):
        with ThreadPoolExecutor(max_workers=count) as executor:
            return [future.result(timeout=20) for future in
                    [executor.submit(work, index) for index in range(count)]]

    def test_simultaneous_requests_make_one_provider_call(self):
        original = self.tcgdex.handler
        release = threading.Event()

        def slow(request):
            release.wait(0.3)
            return original(request)

        self.tcgdex.handler = slow
        clients = [self.make_client() for _ in range(5)]
        results = self.together(5, lambda i: clients[i].get("/cards?q=testmon"))
        self.assertEqual([r.status_code for r in results], [200] * 5)
        self.assertEqual(len(self.tcgdex.searches()), 1)
        self.assertEqual(self.tcgdex.paths().count("/sets"), 1)
        self.assertEqual(len({r.json()["cards"][0]["id"] for r in results}), 1)
        card_id = results[0].json()["cards"][0]["id"]
        self.together(5, lambda i: clients[i].get(f"/cards/{card_id}"))
        self.assertEqual(self.tcgdex.paths().count("/cards/new2-2"), 1)

    def test_simultaneous_failures_share_one_call(self):
        def failing(request):
            self.tcgdex.calls.append(str(request.url))
            threading.Event().wait(0.3)
            return httpx.Response(500)

        self.tcgdex.handler = failing
        clients = [self.make_client() for _ in range(5)]
        results = self.together(5, lambda i: clients[i].get("/cards?q=testmon"))
        self.assertEqual({r.status_code for r in results}, {503})
        self.assertEqual(len(self.tcgdex.calls), 1)

    def test_concurrent_first_saves_create_one_card(self):
        set_id = "shared-set"
        with Session(self.engine) as session:
            session.add(CardSet(id=set_id, name="Set"))
            session.commit()
        item = CardSummary("race-1", "Race", "1", "race", "Set")
        barrier = threading.Barrier(6)

        def save(_index):
            with Session(self.engine, autoflush=False) as session:
                barrier.wait(5)
                return storage.save_card(session, "tcgdex", item, set_id)

        self.assertEqual(len(set(self.together(6, save))), 1)
        self.assertEqual((self.count(Card), self.count(CardExternalId)), (1, 1))


if __name__ == "__main__":
    unittest.main()
