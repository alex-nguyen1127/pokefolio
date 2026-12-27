"""Sorted search, and the daily list prices that search shows."""

from datetime import timedelta
import json
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.cards.types import CardSummary, SearchPage
from app.models import Card, CardApiCache, CardListPrice, SealedPriceRecord, SealedProduct
from app.services.card_prices import name_key, number_key
from app.services.search import number_order
from tests.card_fixtures import CardApiTestCase, SecondProvider, summary

NOW = "2026-06-30T00:00:00+00:00"


class SortTestCase(CardApiTestCase):
    """Two card sets and three sealed products. "old1" is the older set."""

    page_size = 24
    sets = (("old1", "Old Set"), ("new2", "New Set"))
    cards = (  # ID, name, number, set, price (None: not listed), several versions
        ("old1-1", "Testmon", "1", "old1", "5.00", False),
        ("old1-2", "Énergie Testmon", "2", "old1", "20.00", True),
        ("old1-10", "Testmon Ten", "10", "old1", None, False),
        ("old1-TG01", "Testmon Gallery", "TG01", "old1", "1.00", False),
        ("new2-2", "Alpha Testmon", "2", "new2", "5.00", False),
    )
    products = (  # ID, name, set name, price
        ("box", "Testmon Box", "Zebra Sealed", "120.00"),
        ("pack", "Testmon Pack", "Zebra Sealed", "5.00"),
        ("tin", "Testmon Tin", "Zebra Sealed", None),
    )

    def setUp(self):
        super().setUp()
        self.tcgdex.sets = [{"id": i, "name": n} for i, n in self.sets]
        self.tcgdex.matches = [summary(c[0], c[1], c[2], c[3], "") for c in self.cards]
        self.broken = False
        self.tcgdex.handler = self.answer
        self.save_data()

    def answer(self, request):
        if request.url.path != "/v2/en/cards":
            return type(self.tcgdex).handler(self.tcgdex, request)
        self.tcgdex.calls.append(str(request.url))
        if self.broken:
            return httpx.Response(500)
        asked = parse_qs(urlsplit(str(request.url)).query)
        wanted = asked.get("set.id", [""])[0].removeprefix("eq:")
        name = asked.get("name", [""])[0].removeprefix("like:").casefold()
        return httpx.Response(200, content=json.dumps([
            c for c in self.tcgdex.matches
            if (not wanted or c["id"].rsplit("-", 1)[0] == wanted)
            and name in c["name"].casefold()]).encode())

    def save_data(self):
        names = dict(self.sets)
        with Session(self.engine) as session:
            for card_id, name, number, set_id, price, several in self.cards:
                if price is not None:
                    session.add(CardListPrice(
                        provider="tcgcsv", external_id=card_id, group_id=set_id,
                        set_name=names[set_id], number=number, name=name, price=price,
                        several=several, saved_at=func.now()))
            for product_id, name, set_name, price in self.products:
                session.add(SealedProduct(
                    id=product_id, name=name, type="Tin", set_name=set_name,
                    last_seen_at=func.now()))
                session.flush()
                session.add(SealedPriceRecord(
                    sealed_product_id=product_id, source="test", currency="USD", market=price,
                    saved_at=func.now()))
            session.commit()

    def sorted(self, query, expected=200):
        return self.get(f"/search?{query}", expected)

    @staticmethod
    def names(result):
        return [(item.get("card") or item["product"])["name"] for item in result["items"]]


class OrderTests(SortTestCase):
    def test_price_orders_mix_cards_and_products_with_unpriced_last(self):
        dear = self.sorted("q=testmon&sort=price_desc")
        self.assertEqual(self.names(dear), [
            "Testmon Box", "Énergie Testmon", "Alpha Testmon", "Testmon", "Testmon Pack",
            "Testmon Gallery", "Testmon Ten", "Testmon Tin"])
        self.assertEqual(self.names(self.sorted("q=testmon&sort=price_asc")), [
            "Testmon Gallery", "Alpha Testmon", "Testmon", "Testmon Pack", "Énergie Testmon",
            "Testmon Box", "Testmon Ten", "Testmon Tin"])
        cards = [item["card"] for item in dear["items"] if "card" in item]
        self.assertEqual((cards[0]["price"], cards[0]["price_from"]), ("20.00", True))
        self.assertNotIn("price_from", cards[1])
        self.assertNotIn("price", cards[-1])
        self.assertEqual((dear["total"], dear["card_total"], dear["sealed_total"],
                          dear["incomplete"], dear["cards_failed"]), (8, 5, 3, False, False))

    def test_name_and_card_number(self):
        self.assertEqual(self.names(self.sorted("q=testmon&sort=name")), [
            "Alpha Testmon", "Énergie Testmon", "Testmon", "Testmon Box", "Testmon Gallery",
            "Testmon Pack", "Testmon Ten", "Testmon Tin"])
        # 1, 2 (newest set first), 10, lettered; then the products.
        self.assertEqual(self.names(self.sorted("q=testmon&sort=number")), [
            "Testmon", "Alpha Testmon", "Énergie Testmon", "Testmon Ten", "Testmon Gallery",
            "Testmon Box", "Testmon Pack", "Testmon Tin"])
        self.assertEqual(sorted(["TG10", "10", "SV2", "2", "TG2", "1", "?"], key=number_order),
                         ["1", "2", "10", "?", "SV2", "TG2", "TG10"])

    def test_kinds_filters_and_an_unsorted_search_that_stays_as_it_was(self):
        cards = self.sorted("q=testmon&sort=name&kind=card")
        self.assertEqual((cards["total"], cards["sealed_total"]), (5, 0))
        sealed = self.sorted("sort=price_asc&kind=sealed")
        self.assertEqual(self.names(sealed), ["Testmon Pack", "Testmon Box", "Testmon Tin"])
        self.assertEqual(self.sorted("sort=name&kind=sealed&type=Case")["total"], 0)
        # Card-only filters hide sealed products.
        self.assertEqual(self.sorted("q=testmon&sort=name&rarity=Rare")["sealed_total"], 0)
        sets = {s["name"]: s["id"] for s in self.get("/cards/sets")["sets"]}
        chosen = self.sorted(f"sort=name&set={sets['New Set']}")
        self.assertEqual(self.names(chosen), ["Alpha Testmon"])
        unsorted = self.get("/cards?q=testmon")
        self.assertEqual([c["number"] for c in unsorted["cards"]], ["2", "1", "2", "10", "TG01"])
        self.assertEqual(unsorted["cards"][0]["price"], "5.00")

    def test_a_sort_asks_the_provider_nothing_more_and_saves_only_the_page(self):
        with patch.dict("os.environ", {"CARD_API_PAGE_SIZE": "3"}):
            self.get("/cards?q=testmon")
            calls = len(self.tcgdex.calls)
            with Session(self.engine) as session:
                before = session.scalar(select(func.count()).select_from(Card))
            pages = [self.sorted(f"q=testmon&sort=price_desc&page={n}") for n in (1, 2, 3, 4)]
        self.assertEqual(len(self.tcgdex.calls), calls)
        names = [name for page in pages for name in self.names(page)]
        self.assertEqual((len(names), len(set(names))), (8, 8))
        self.assertEqual([(p["total"], p["page_size"]) for p in pages], [(8, 3)] * 4)
        self.assertEqual(pages[3]["items"], [])
        self.assertEqual(before, 3)  # The unsorted page; sorting showed the other two.
        with Session(self.engine) as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Card)), 5)


class FailureTests(SortTestCase):
    def test_one_source_failing_still_shows_the_other_sorted(self):
        self.broken = True
        result = self.sorted("q=testmon&sort=price_desc")
        self.assertEqual(self.names(result), ["Testmon Box", "Testmon Pack", "Testmon Tin"])
        self.assertEqual((result["cards_failed"], result["card_total"]), (True, None))
        self.sorted("q=testmon&sort=name&kind=card", 503)
        self.sorted("q=testmon&sort=name&rarity=Rare", 503)

    def test_an_old_answer_is_stale_and_saved_cards_are_incomplete(self):
        first = self.sorted("q=testmon&sort=name&kind=card")
        self.age(CardApiCache, expires_at=timedelta(hours=25))
        self.broken = True
        stale = self.sorted("q=testmon&sort=name&kind=card")
        self.assertEqual((self.names(stale), stale["stale"]), (self.names(first), True))
        with Session(self.engine) as session:
            session.query(CardApiCache).filter(CardApiCache.key.startswith("search:")).delete()
            session.commit()
        saved = self.sorted("q=testmon&sort=price_desc&kind=card")
        self.assertEqual((saved["incomplete"], saved["card_total"], saved["total"]),
                         (True, None, 5))
        self.assertEqual(self.names(saved)[0], "Énergie Testmon")
        self.assertEqual(saved["items"][0]["card"]["price"], "20.00")

    def test_requests_are_checked(self):
        for query, field in (
            ("q=testmon", "sort"), ("q=testmon&sort=best", "sort"),
            ("q=testmon&sort=name&kind=x", "kind"), ("q=a&sort=name", "q"),
            ("sort=name&kind=card", "q"), ("q=testmon&sort=name&category=x", "category"),
            ("q=testmon&sort=name&type=Tin", "type"), ("sort=name&kind=sealed&type=Water", "type"),
            ("sort=name&set=unknown", "set"), ("q=testmon&sort=name&page=0", "page"),
            ("sort=name&set=" + "x" * 51, "set"),
        ):
            with self.subTest(query=query):
                detail = self.sorted(query, 422)["detail"]
                self.assertEqual(detail[0]["loc"], ["query", field])
        self.assertEqual(self.client.get("/search?q=testmon&sort=name").headers["cache-control"],
                         "no-store")
        other = self.make_client(authenticated=False)
        for query in ("q=testmon&sort=name", "sort=name&kind=sealed", "sort=bad"):
            self.assertEqual(other.get(f"/search?{query}").status_code, 401)


class Pages(SecondProvider):
    """Cursor paging without totals, two cards a page."""

    def search(self, query, catalog, cursor, deadline):
        self._call("search", query, cursor)
        if self.fail_from is not None and int(cursor or 0) >= self.fail_from:
            from app.cards.types import ProviderUnavailable
            raise ProviderUnavailable("down")
        start = int(cursor or 0)
        return SearchPage(tuple(self.cards[start:start + 2]),
                          next_cursor=str(start + 2) if start + 2 < len(self.cards) else None)


class CursorTests(CardApiTestCase):
    page_size = 24

    def search(self, fail_from):
        provider = Pages()
        provider.cards = [CardSummary(f"u{n}", f"Card {9 - n}", str(n), "SET:OLD", "Old Set")
                          for n in range(9)]
        provider.fail_from = fail_from
        with patch("app.api.routes.cards.configured_provider",
                   return_value=("second", provider)):
            return self.get("/search?q=card&sort=name&kind=card")

    def test_every_page_is_loaded_before_sorting(self):
        result = self.search(None)
        self.assertEqual([i["card"]["name"] for i in result["items"]],
                         [f"Card {n}" for n in range(1, 10)])
        self.assertEqual((result["card_total"], result["incomplete"]), (9, False))

    def test_a_later_page_that_fails_leaves_it_incomplete(self):
        result = self.search(4)
        self.assertEqual((result["total"], result["card_total"], result["incomplete"]),
                         (4, None, True))


class SpeedTests(SortTestCase):
    sets = tuple((f"s{n}", f"Set {n}") for n in range(20))
    cards = tuple((f"s{n % 20}-{n}", f"Testmon {n}", str(n), f"s{n % 20}", f"{n % 97}.00", False)
                  for n in range(2000))
    products = tuple((f"p{n}", f"Testmon Product {n}", "Zebra Sealed", f"{n % 89}.00")
                     for n in range(3000))

    def test_2000_cards_and_3000_products_with_a_fixed_number_of_queries(self):
        self.sorted("q=testmon&sort=price_desc")  # Fetched, and the page saved.
        statements = []
        event.listen(self.engine, "before_cursor_execute",
                     lambda *args: statements.append(args[2]))
        counts = []
        for query in ("q=testmon&sort=price_desc", "q=testmon&sort=price_desc&page=150"):
            self.sorted(query)  # Save that page's cards first.
            statements.clear()
            started = time.monotonic()
            result = self.sorted(query)
            self.assertLess(time.monotonic() - started, 3)
            self.assertEqual((result["total"], len(result["items"])), (5000, 24))
            cards = sum("card" in item for item in result["items"])
            # Saving and reading a shown card takes its own statements, as unsorted does.
            counts.append(len(statements) - sum(
                " cards" in s or "card_external_ids" in s for s in statements))
            self.assertLessEqual(cards, 24)
        self.assertLess(max(counts), 30)


class KeyTests(unittest.TestCase):
    def test_numbers_and_names_agree_across_lists(self):
        for first, second in (("001/131", "1"), ("TG01/TG30", "TG01"), ("SWSH001", "swsh001")):
            self.assertEqual(number_key(first), number_key(second))
        for first, second in (
            ("Iron Leaves EX", "Iron Leaves ex"), ("Pokédex", "Pokedex"),
            ("Pikachu - 001/131", "Pikachu"), ("Eevee (Full Art) (176)", "Eevee"),
            ("Professor's Research [Professor Oak]", "Professor’s Research"),
            ("Basic Grass Energy", "Grass Energy"), ("Pikachu-EX", "Pikachu EX"),
        ):
            self.assertEqual(name_key(first), name_key(second), first)
        self.assertNotEqual(name_key("Mew"), name_key("Mewtwo"))


if __name__ == "__main__":
    unittest.main()
