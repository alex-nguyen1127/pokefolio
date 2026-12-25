"""TCGdex adapter behaviour and the contract every adapter must satisfy."""

import unittest

import httpx

from app.cards.gateway import ProviderGateway
from app.cards.providers.tcgdex import TCGdexProvider
from app.cards.types import (
    CARD_TYPES, POKEMON_TYPES, CardSummary, Deadline, ProviderNotFound,
    ProviderResponseError, SearchQuery,
)
from card_fixtures import FakeTcgdex, SecondProvider, block_network


class AdapterContract:
    """Shared checks. A new adapter adds a subclass providing ``make_provider``."""

    def setUp(self):
        block_network(self)
        self.provider = self.make_provider()
        self.catalog = self.provider.list_sets(Deadline(5))

    def all_matches(self, query):
        cards, cursor = [], None
        while True:
            page = self.provider.search(query, self.catalog, cursor, Deadline(5))
            cards.extend(page.cards)
            cursor = page.next_cursor
            if cursor is None:
                return cards, page.total

    def test_search_returns_app_objects_from_listed_sets(self):
        cards, total = self.all_matches(SearchQuery(text="testmon"))
        sets = {s.external_id: s.order for s in self.catalog.sets}
        self.assertTrue(cards)
        self.assertIn(total, (None, len(cards)))
        for card in cards:
            self.assertIsInstance(card, CardSummary)
            self.assertIn(card.set_external_id, sets)
        orders = [sets[card.set_external_id] for card in cards]
        self.assertEqual(orders, sorted(orders, reverse=True))
        self.assertEqual(len({card.external_id for card in cards}), len(cards))

    def test_get_card_returns_the_requested_card_in_app_terms(self):
        wanted = self.all_matches(SearchQuery(text="testmon"))[0][0]
        detail = self.provider.get_card(wanted.external_id, Deadline(5))
        self.assertEqual(detail.summary.external_id, wanted.external_id)
        self.assertIn(detail.card_type, (None, *CARD_TYPES))
        self.assertTrue(set(detail.pokemon_types) <= set(POKEMON_TYPES))
        for price in detail.prices:
            self.assertEqual(len(price.currency), 3)

    def test_unknown_card(self):
        with self.assertRaises(ProviderNotFound):
            self.provider.get_card("does-not-exist", Deadline(5))

    def test_series_and_filters(self):
        ids = {s.external_id for s in self.catalog.sets}
        self.assertTrue(ids <= set(self.provider.list_series(Deadline(5))))
        self.assertTrue(self.provider.list_filters(Deadline(5)).rarities)


class SecondProviderContractTests(AdapterContract, unittest.TestCase):
    def make_provider(self):
        return SecondProvider()


class TCGdexContractTests(AdapterContract, unittest.TestCase):
    def make_provider(self):
        self.fake = FakeTcgdex().install(self)
        return TCGdexProvider(ProviderGateway(calls_per_minute=600))


class TCGdexAdapterTests(unittest.TestCase):
    def setUp(self):
        block_network(self)
        self.fake = FakeTcgdex().install(self)
        self.provider = TCGdexProvider(ProviderGateway(calls_per_minute=600))
        self.catalog = self.provider.list_sets(Deadline(5))

    def search(self, **query):
        return self.provider.search(SearchQuery(**query), self.catalog, None, Deadline(5))

    def name_filter(self, text):
        self.search(text=text)
        return self.fake.searches()[-1]["name"][0]

    def test_special_characters_cannot_alter_the_query(self):
        self.assertEqual(self.name_filter("a|b,c*d"), "like:a b c d")
        self.assertEqual(self.name_filter("not:pikachu"), "like:not:pikachu")
        self.assertEqual(self.name_filter("x&rarity=eq:Rare#%20+"), "like:x&rarity=eq:Rare#%20+")
        self.assertEqual(set(self.fake.searches()[-1]), {"name"})
        self.assertEqual(self.name_filter("Type: Null"), "like:Type: Null")
        calls = len(self.fake.calls)
        for query in ({"text": "|,*"}, {"rarity": "Rare|Common"}, {"rarity": "a,b"}):
            self.assertEqual(self.search(**query).cards, ())
        self.assertEqual(len(self.fake.calls), calls)

    def test_both_apostrophes_and_poke_spellings(self):
        self.assertEqual(self.name_filter("farfetch'd"), "like:farfetch'd|farfetch’d")
        self.assertEqual(self.name_filter("poke ball"), "like:poke ball|poké ball")
        self.assertEqual(self.name_filter("Poké Ball"), "like:Poke Ball|Poké Ball")

    def test_pocket_and_unlisted_sets_never_appear(self):
        self.assertEqual({s.external_id for s in self.catalog.sets}, {"old1", "new2"})
        self.assertEqual([c.external_id for c in self.search(text="testmon").cards],
                         ["new2-2", "new2-10", "old1-4"])
        self.assertEqual(self.provider.list_filters(Deadline(5)).rarities, ("common", "Rare"))
        self.assertNotIn("A1", self.provider.list_series(Deadline(5)))

    def test_an_empty_digital_set_list_is_rejected(self):
        original = self.fake.handler
        self.fake.handler = lambda request: (
            httpx.Response(200, json={"name": "Pocket", "sets": []})
            if request.url.path.endswith("/series/tcgp") else original(request))
        with self.assertRaises(ProviderResponseError):
            self.provider.list_sets(Deadline(5))

    def test_ids_are_encoded_and_the_returned_card_checked(self):
        for external_id, encoded in (("exu-%3F", "exu-%253F"), ("exu-!", "exu-%21"),
                                     ("a/b?c", "a%2Fb%3Fc")):
            with self.subTest(external_id=external_id):
                with self.assertRaises(ProviderNotFound):
                    self.provider.get_card(external_id, Deadline(5))
                self.assertTrue(self.fake.calls[-1].endswith("/cards/" + encoded))
        self.fake.cards["Testmon"] = self.fake.cards["old1-4"]  # Name lookup quirk.
        with self.assertRaises(ProviderResponseError):
            self.provider.get_card("Testmon", Deadline(5))

    def test_untrusted_values_are_checked(self):
        self.fake.cards["old1-4"] |= {
            "rarity": "None", "hp": "120", "types": "Fire", "category": "Spell",
            "image": "https://untrusted.example.test/x", "illustrator": "a" * 300,
            "pricing": {"tcgplayer": {"unit": "USD", "updated": "yesterday", "normal": {
                "lowPrice": -1, "midPrice": "2", "highPrice": 1e20, "marketPrice": True}}},
        }
        detail = self.provider.get_card("old1-4", Deadline(5))
        self.assertEqual((detail.rarity, detail.hp, detail.pokemon_types, detail.card_type,
                          detail.summary.image_url, detail.artist, detail.prices),
                         (None, None, (), None, None, None, ()))
        self.fake.matches = [None]
        with self.assertRaises(ProviderResponseError):
            self.search(text="testmon")


if __name__ == "__main__":
    unittest.main()
