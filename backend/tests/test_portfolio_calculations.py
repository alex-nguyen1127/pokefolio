"""Average-cost replay and rounding, without a database."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import unittest
from uuid import UUID

from app.cards.providers.tcgdex import _prices, _printing
from app.models import Transaction
from app.services.portfolio import money, never_negative, position

START = datetime(2026, 1, 1, tzinfo=timezone.utc)


def trades(*rows):
    """(type, quantity, price[, day]) in the order they were entered."""
    return [
        Transaction(
            id=UUID(int=number), type=kind, quantity=quantity, price_per_unit=Decimal(price),
            traded_on=date(2026, 1, day[0] if day else 1),
            created_at=START + timedelta(seconds=number))
        for number, (kind, quantity, price, *day) in enumerate(rows, 1)
    ]


class PositionCalculationTests(unittest.TestCase):
    def numbers(self, *rows):
        result = position(trades(*rows))
        return result.quantity, str(money(result.cost)), str(money(result.realized))

    def test_worked_example(self):
        rows = (("BUY", 2, "75.00"), ("BUY", 1, "85.00"), ("SELL", 1, "100.00"))
        self.assertEqual(self.numbers(*rows), (2, "156.67", "21.67"))
        result = position(trades(*rows))
        self.assertEqual(str(money(result.cost / result.quantity)), "78.33")

    def test_dates_apply_before_entry_order(self):
        # Entered last but dated first, so it is part of the average at the sale.
        self.assertEqual(
            self.numbers(("BUY", 1, "20.00", 2), ("SELL", 1, "30.00", 3), ("BUY", 1, "10.00", 1)),
            (1, "15.00", "15.00"))

    def test_selling_everything_resets_the_average(self):
        self.assertEqual(
            self.numbers(("BUY", 3, "10.00"), ("SELL", 3, "20.00"), ("BUY", 1, "50.00")),
            (1, "50.00", "30.00"))

    def test_repeating_averages_leave_no_residue(self):
        rows = [("BUY", 2, "0.00"), ("BUY", 1, "1.00")] + [("SELL", 1, "0.00")] * 3
        result = position(trades(*rows))
        self.assertEqual((result.quantity, result.cost), (0, 0))
        self.assertEqual(str(money(result.realized)), "-1.00")

    def test_rounding_is_half_up_and_never_negative_zero(self):
        self.assertEqual(str(money(Decimal("0.005"))), "0.01")
        self.assertEqual(str(money(Decimal("0.00499999999999999999999999"))), "0.01")
        self.assertEqual(str(money(Decimal("-0.001"))), "0.00")

    def test_running_quantity_is_checked_on_every_date(self):
        self.assertTrue(never_negative(trades(("BUY", 1, "1", 1), ("SELL", 1, "1", 1))))
        self.assertFalse(never_negative(trades(
            ("BUY", 1, "1", 2), ("SELL", 1, "1", 1), ("BUY", 5, "1", 3))))


class PrintingTranslationTests(unittest.TestCase):
    def test_provider_spellings_become_app_names(self):
        for given, expected in (
            ("normal", "normal"), ("holofoil", "holofoil"),
            ("reverse-holofoil", "reverse-holofoil"), ("reverseHolofoil", "reverse-holofoil"),
            ("1st-edition-holofoil", "1st-edition-holofoil"),
            ("1stEditionHolofoil", "1st-edition-holofoil"),
            ("unlimited holofoil", "unlimited-holofoil"),
        ):
            with self.subTest(given):
                self.assertEqual(_printing(given), expected)

    def test_two_spellings_of_one_printing_are_saved_once(self):
        prices = _prices({"tcgplayer": {
            "unit": "USD", "reverse-holofoil": {"marketPrice": 1},
            "reverseHolofoil": {"marketPrice": 2}}})
        self.assertEqual([(p.printing, p.market) for p in prices],
                         [("reverse-holofoil", Decimal("1.00"))])


if __name__ == "__main__":
    unittest.main()
