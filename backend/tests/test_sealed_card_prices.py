"""The daily download also keeps single cards' list prices, from the same files."""

from decimal import Decimal
import unittest
from unittest.mock import patch

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CardListPrice, CardSet, SealedSync
from app.sealed import registry
from app.services.card_prices import list_prices
from app.services.sealed_sync import FORMAT
from tests.sealed_fixtures import envelope, price, product
from tests.test_sealed_sync import SyncTestCase


def card(product_id, group_id, name, number):
    item = product(product_id, group_id, name, image=False)
    item["extendedData"] = [{"name": "Number", "value": number}]
    return item


class CardPriceTests(SyncTestCase):
    def setUp(self):
        super().setUp()
        self.source.products[1] += [
            card(101, 1, "Testmon", "001/100"), card(102, 1, "Testmon (Poke Ball Pattern)", "001/100"),
            card(103, 1, "Raremon - 002/100", "002/100")]
        self.source.prices[1] += [
            price(101, 3, "Holofoil"), price(101, 2, "Reverse Holofoil"), price(102, 90),
            price(103, None)]

    def run_job(self):
        self.job().run_round()

    def cards(self):
        with Session(self.engine) as session:
            return {row.external_id: (row.set_name, row.number, row.name, row.price, row.several)
                    for row in session.scalars(select(CardListPrice))}

    def found(self, *wanted):
        with Session(self.engine) as session:
            if session.get(CardSet, "old") is None:
                session.add(CardSet(id="old", name="Old Set"))
                session.commit()
            return list_prices(session, wanted)

    def test_card_prices_are_saved_without_another_request(self):
        self.run_job()
        self.assertEqual(len(self.source.calls), 6)  # Stamp, groups and two groups' two files.
        saved = self.cards()
        self.assertEqual(saved["101"], (
            "Old Set", "001/100", "Testmon", Decimal("2.00"), True))
        self.assertEqual(saved["102"][3:], (Decimal("90.00"), False))
        self.assertEqual(self.found(("Old Set", "1", "Testmon"), ("Old Set", "2", "Raremon"),
                                    ("Old Set", "1", "Othermon"), ("New Set", "1", "Testmon")),
                         [(Decimal("2.00"), True), None, None, None])

    def test_two_card_sets_of_one_name_get_no_link(self):
        self.run_job()
        self.found()
        with Session(self.engine) as session:
            session.add(CardSet(id="twin", name="Old Set"))
            session.commit()
        self.assertEqual(self.found(("Old Set", "1", "Testmon")), [None])

    def test_a_group_read_before_card_prices_is_read_once_more(self):
        self.run_job()
        with Session(self.engine) as session:
            session.query(CardListPrice).delete()
            for row in session.scalars(select(SealedSync)):
                row.modified = None if not row.group_id else row.modified.removeprefix(FORMAT)
            session.commit()
            done = session.get(SealedSync, (registry.provider_key(), "")).synced_at
        self.source.calls.clear()
        self.run_job()  # Within the day, with nothing newly published.
        self.assertEqual(sorted(self.source.paths()), sorted([
            "last-updated.txt", "groups", "1/products", "1/prices", "2/products", "2/prices"]))
        self.assertEqual(len(self.cards()), 4)
        with Session(self.engine) as session:
            self.assertEqual(
                session.get(SealedSync, (registry.provider_key(), "")).synced_at, done)
        self.source.calls.clear()
        self.run_job()
        self.assertEqual(self.source.calls, [])
        self.next_update()
        self.run_job()
        self.assertEqual(sorted(self.source.paths()), [
            "1/prices", "2/prices", "groups", "last-updated.txt"])

    def test_an_interrupted_second_reading_keeps_the_list_finished_and_resumes(self):
        self.run_job()
        with Session(self.engine) as session:
            for row in session.scalars(select(SealedSync)):
                row.modified = None
            session.commit()
        self.source.fail = {"1/products": 500}
        self.run_job()
        with Session(self.engine) as session:
            self.assertIsNotNone(session.get(SealedSync, (registry.provider_key(), "")).synced_at)
        self.source.fail = {}
        self.source.calls.clear()
        self.run_job()
        self.assertIn("1/products", self.source.paths())
        self.assertNotIn("2/products", self.source.paths())

    def test_prices_follow_the_list_and_bad_answers_wipe_nothing(self):
        self.run_job()
        before = self.cards()
        for failure in ({"1/prices": envelope([])}, {"1/prices": b"nonsense"}):
            self.next_update()
            self.source.fail = {
                key: value if isinstance(value, bytes) else __import__("json").dumps(value).encode()
                for key, value in failure.items()}
            self.run_job()
            self.assertEqual(self.cards(), before)
        self.source.fail = {}
        self.next_update()
        self.source.prices[1] = [p for p in self.source.prices[1] if p["productId"] != 102]
        self.run_job()  # The product list is unchanged, so only prices are read.
        self.assertEqual(self.cards()["102"][3:], (None, False))
        self.next_update()
        self.source.groups[0]["modifiedOn"] = "m2"
        self.source.products[1] = [p for p in self.source.products[1] if p["productId"] != 101]
        self.run_job()
        self.assertNotIn("101", self.cards())

    def test_names_of_groups_as_card_sets_know_them(self):
        from app.sealed.providers.tcgcsv import _card_set_name
        for group, card_set in (
            ("SV: Scarlet & Violet 151", "151"), ("XY - Evolutions", "Evolutions"),
            ("SM Base Set", "Sun & Moon"), ("EX Dragon", "Dragon"),
            ("McDonald's Promos 2024", "McDonald's Collection 2024"),
            ("SWSH09: Brilliant Stars", "Brilliant Stars"),
            ("EX Trainer Kit 1: Latias & Latios", "EX Trainer Kit 1: Latias & Latios"),
            ("Base Set (Shadowless)", "Base Set (Shadowless)"),
        ):
            self.assertEqual(_card_set_name(group), card_set, group)


if __name__ == "__main__":
    unittest.main()
