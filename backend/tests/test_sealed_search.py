"""Sealed search also finds the products of a set by the words of its name."""

import unittest

from tests.sealed_fixtures import SealedTestCase


class SealedSetNameTests(SealedTestCase):
    def setUp(self):
        super().setUp()
        for product_id, name, set_name, kind in (
            ("swsh", "Base Box", "SWSH01: Sword & Shield Base Set", "Booster Box"),
            ("mcd", "Promo Pack", "McDonald's Promos 2024", "Booster Pack"),
            ("bw", "Old Box", "Black and White", "Booster Box"),
            ("xy", "Evolutions Box", "XY - Evolutions", "Booster Box"),
            ("lit", "Sword and Shield Tin", "Other", "Tin"),
            ("odd", "100% Box", "Under_Score", "Booster Box"),
        ):
            self.sealed(product_id, name=name, set_name=set_name, kind=kind)

    def found(self, query):
        result = self.get(f"/sealed?{query}")
        self.assertEqual(result["total"], len(result["products"]))
        return sorted(product["id"] for product in result["products"])

    def test_and_ampersand_and_punctuation_find_the_same_sets(self):
        for text, expected in (
            ("sword and shield", ["lit", "swsh"]), ("sword %26 shield", ["swsh"]),
            ("mcdonalds", ["mcd"]), ("black %26 white", ["bw"]), ("black and white", ["bw"]),
            ("xy evolutions", ["xy"]), ("and", ["bw", "lit"]),
            # Literal matches stay as they were.
            ("100%25", ["odd"]), ("der_sco", ["odd"]), ("%25_", []),
        ):
            with self.subTest(text=text):
                self.assertEqual(self.found(f"q={text}"), expected)

    def test_filters_and_pages_apply_to_the_added_products(self):
        self.assertEqual(self.found("q=sword+and+shield&type=Tin"), ["lit"])
        self.assertEqual(self.found("q=mcdonalds&type=Booster+Box"), [])
        for number in range(30):
            self.sealed(f"m{number:02}", set_name="McDonald's Promos 2019")
        pages = [self.get(f"/sealed?q=mcdonalds&page={n}") for n in (1, 2)]
        ids = [product["id"] for page in pages for product in page["products"]]
        self.assertEqual((pages[0]["total"], len(ids), len(set(ids))), (31, 31, 31))


if __name__ == "__main__":
    unittest.main()
