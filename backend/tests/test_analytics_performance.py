"""Value over time: the worked example, a reference calculation, days and gaps."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fractions import Fraction
import random
import unittest
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CardPriceHistory, Transaction
from tests.analytics_fixtures import AnalyticsTestCase, at, on


def cents(value):
    """Half-up rounding of an exact fraction, kept separate from the app's code."""
    whole = int(abs(value) * 100 + Fraction(1, 2))
    return f"{'-' if value < 0 and whole else ''}{whole // 100}.{whole % 100:02d}"


class WorkedExampleTests(AnalyticsTestCase):
    def test_worked_example(self):
        self.add("BUY", 2, "75.00", on(0))
        self.add("BUY", 1, "85.00", on(0))
        self.add("SELL", 1, "100.00", on(0))
        self.check("alpha", at(2), {"holofoil": "90.00"})
        self.check("alpha", at(4), {"holofoil": "80.00"})
        result = self.performance(at(4, 13))
        unpriced = ("156.67", "0.00", "21.67", None, None, 1, False)
        self.assertEqual(self.rows(result), {
            on(0): unpriced, on(1): unpriced,
            on(2): ("156.67", "156.67", "21.67", "180.00", "45.00", 0, False),
            on(3): ("156.67", "156.67", "21.67", "180.00", "45.00", 0, True),
            on(4): ("156.67", "156.67", "21.67", "160.00", "25.00", 0, False),
        })
        self.assertEqual(result["first_price_date"], on(2))
        # The same days seen later: today is now carried forward too.
        self.assertEqual(self.rows(self.performance(at(5)))[on(5)],
                         ("156.67", "156.67", "21.67", "160.00", "25.00", 0, True))


class ReferenceTests(AnalyticsTestCase):
    def test_random_histories_match_a_separate_calculation(self):
        printings = ("holofoil", "normal")
        for seed in range(6):
            with self.subTest(seed=seed):
                self.run_history(random.Random(seed), f"c{seed}", printings)

    def run_history(self, chance, prefix, printings):
        from uuid import uuid4
        from app.models import User
        user = uuid4()
        with Session(self.engine) as session:
            session.add(User(id=user, email=f"{prefix}@example.test", password_hash="unused"))
            session.commit()
        cards, days = [f"{prefix}-{n}" for n in range(3)], 40
        trades, checks, owned = [], {}, {}
        for card_id in cards:
            self.plain_card(card_id)
        for day in range(days):
            for card_id in cards:
                printing = chance.choice(printings)
                have = owned.get((card_id, printing), 0)
                if chance.random() < 0.12:
                    kind = "SELL" if have and chance.random() < 0.4 else "BUY"
                    quantity = chance.randint(1, have) if kind == "SELL" else chance.randint(1, 7)
                    price = f"{chance.randint(0, 20000) / 100:.2f}"
                    owned[card_id, printing] = have + (quantity if kind == "BUY" else -quantity)
                    trades.append((day, card_id, printing, kind, quantity, Fraction(price)))
                    self.add(kind, quantity, price, on(day), card_id, printing, user)
                if chance.random() < 0.15:
                    prices = {p: chance.choice([None, f"{chance.randint(1, 30000) / 100:.2f}"])
                              for p in printings if chance.random() < 0.7}
                    checks.setdefault(card_id, []).append((day, prices))
                    self.check(card_id, at(day), prices)

        result = self.performance(at(days - 1, 23), user=user)
        first = min(trade[0] for trade in trades)
        self.assertEqual([p["date"] for p in result["points"]],
                         [on(day) for day in range(first, days)])
        for day, actual in zip(range(first, days), self.rows(result).values()):
            total = priced = realized = value = Fraction(0)
            held = unpriced = 0
            estimated = False
            for key in sorted({(t[1], t[2]) for t in trades}):
                quantity, cost, profit = 0, Fraction(0), Fraction(0)
                for when, card_id, printing, kind, count, price in trades:
                    if (card_id, printing) != key or when > day:
                        continue
                    if kind == "BUY":
                        quantity, cost = quantity + count, cost + count * price
                    else:
                        removed = cost * count / quantity
                        quantity, cost = quantity - count, cost - removed
                        profit += count * price - removed
                realized += Fraction(cents(profit))
                if not quantity:
                    continue
                held += 1
                total += Fraction(cents(cost))
                seen = [c for c in checks.get(key[0], []) if c[0] <= day]
                market = seen[-1][1].get(key[1]) if seen else None
                if market is None:
                    unpriced += 1
                    continue
                priced += Fraction(cents(cost))
                value += Fraction(cents(quantity * Fraction(market)))
                estimated |= seen[-1][0] < day
            nothing = held and unpriced == held
            self.assertEqual(actual, (
                cents(total), cents(priced), cents(realized), None if nothing else cents(value),
                None if nothing else cents(realized + value - priced), unpriced, estimated),
                f"day {day}")


class DayTests(AnalyticsTestCase):
    def setUp(self):
        super().setUp()
        self.add("BUY", 1, "1.00", date(2026, 3, 1))

    def valued(self, result):
        return [(p["date"], str(p["value"])) for p in result["points"]
                if p["value"] is not None and not p["estimated"]]

    def utc(self, *parts):
        return datetime(*parts, tzinfo=timezone.utc)

    def test_a_price_belongs_to_the_users_calendar_day(self):
        self.check("alpha", self.utc(2026, 10, 30, 1), {"holofoil": "5.00"})
        now = self.utc(2026, 11, 2, 12)
        for zone, day in (("UTC", 30), ("America/Los_Angeles", 29), ("Asia/Kolkata", 30)):
            result = self.performance(now, zone=zone)
            self.assertEqual(self.valued(result)[0], (date(2026, 10, day), "5.00"), zone)
            self.assertEqual(result["first_price_date"], date(2026, 10, day), zone)

    def test_days_around_a_clock_change(self):
        # New York springs forward on 8 March: midnight moves from 05:00 to 04:00 UTC.
        for when, market in (((2026, 3, 8, 4, 59), "1.00"), ((2026, 3, 9, 3, 59), "2.00"),
                             ((2026, 3, 9, 4, 0), "3.00")):
            self.check("alpha", self.utc(*when), {"holofoil": market})
        result = self.performance(self.utc(2026, 3, 9, 20), zone="America/New_York")
        self.assertEqual(self.valued(result), [
            (date(2026, 3, 7), "1.00"), (date(2026, 3, 8), "2.00"), (date(2026, 3, 9), "3.00")])
        # Autumn: midnight on 2 November is 05:00 UTC again.
        self.check("alpha", self.utc(2026, 11, 2, 4, 59), {"holofoil": "4.00"})
        result = self.performance(self.utc(2026, 11, 3, 12), zone="America/New_York")
        self.assertIn((date(2026, 11, 1), "4.00"), self.valued(result))

    def test_today_is_in_the_users_zone(self):
        now = self.utc(2026, 6, 10, 23)
        self.assertEqual(self.performance(now, zone="Pacific/Kiritimati")["points"][-1]["date"],
                         date(2026, 6, 11))
        self.assertEqual(self.performance(now, zone="Pacific/Honolulu")["points"][-1]["date"],
                         date(2026, 6, 10))

    def test_a_trade_dated_tomorrow_stays_in_todays_totals(self):
        self.add("BUY", 1, "7.00", date(2026, 6, 11))
        points = self.performance(self.utc(2026, 6, 10, 2), zone="Pacific/Honolulu")["points"]
        self.assertEqual((points[-1]["date"], str(points[-1]["total_cost"])),
                         (date(2026, 6, 9), "8.00"))
        self.assertEqual(str(points[-2]["total_cost"]), "1.00")

    def test_a_first_trade_dated_after_today_gives_one_point(self):
        self.plain_card("beta")
        with Session(self.engine) as session:
            for row in session.scalars(select(Transaction)):
                row.traded_on = date(2026, 6, 11)
            session.commit()
        result = self.performance(self.utc(2026, 6, 10, 2))
        self.assertEqual([(p["date"], str(p["total_cost"])) for p in result["points"]],
                         [(date(2026, 6, 10), "1.00")])


class GapTests(AnalyticsTestCase):
    def test_a_vanished_price_stops_being_carried_forward(self):
        self.add("BUY", 1, "1.00", on(0))
        self.check("alpha", at(0), {"holofoil": "5.00"})
        self.check("alpha", at(2), {})
        self.check("alpha", at(4), {"holofoil": "6.00"})
        rows = self.rows(self.performance(at(4, 13)))
        self.assertEqual([(rows[on(d)][3], rows[on(d)][5], rows[on(d)][6]) for d in range(5)], [
            ("5.00", 0, False), ("5.00", 0, True), (None, 1, False), (None, 1, False),
            ("6.00", 0, False)])

    def test_unpriced_holdings_never_distort_value_or_profit(self):
        self.plain_card("beta")
        self.add("BUY", 1, "10.00", on(0))
        self.add("BUY", 1, "500.00", on(0), "beta")
        self.check("alpha", at(0), {"holofoil": "12.00"})
        self.assertEqual(self.rows(self.performance(at(0, 13)))[on(0)],
                         ("510.00", "10.00", "0.00", "12.00", "2.00", 1, False))

    def test_the_first_source_with_a_price_is_used_as_on_the_dashboard(self):
        self.add("BUY", 1, "1.00", on(0))
        with Session(self.engine) as session:
            session.add_all([CardPriceHistory(
                card_id="alpha", source=source, currency=currency, printing="holofoil",
                market=None if market is None else Decimal(market), saved_at=at(0))
                for source, currency, market in (
                    ("a", "USD", None), ("c", "USD", "9.00"), ("b", "USD", "3.00"),
                    ("a", "EUR", "1.00"))])
            session.commit()
        self.assertEqual(self.rows(self.performance(at(1)))[on(0)][3], "3.00")

    def test_adding_backdating_and_deleting_correct_past_days(self):
        self.check("alpha", at(0), {"holofoil": "10.00"})
        self.add("BUY", 1, "4.00", on(2))
        self.assertEqual(list(self.rows(self.performance(at(3)))), [on(2), on(3)])
        self.add("BUY", 1, "2.00", on(0))
        rows = self.rows(self.performance(at(3)))
        self.assertEqual([(rows[on(d)][0], rows[on(d)][3]) for d in range(4)],
                         [("2.00", "10.00"), ("2.00", "10.00"), ("6.00", "20.00"),
                          ("6.00", "20.00")])
        with Session(self.engine) as session:
            session.delete(session.scalar(select(Transaction).where(Transaction.traded_on == on(0))))
            session.commit()
        self.assertEqual(list(self.rows(self.performance(at(3)))), [on(2), on(3)])

    def test_sold_out_and_empty_portfolios(self):
        empty = self.performance(at(0))
        self.assertEqual(self.rows(empty), {on(0): (
            "0.00", "0.00", "0.00", "0.00", "0.00", 0, False)})
        self.assertIsNone(empty["first_price_date"])
        self.add("BUY", 1, "5.00", on(0))
        self.add("SELL", 1, "8.00", on(1))
        self.assertEqual(self.rows(self.performance(at(2)))[on(2)],
                         ("0.00", "0.00", "3.00", "0.00", "3.00", 0, False))
        self.assertEqual(self.rows(self.performance(at(2)))[on(1)][3:5], ("0.00", "3.00"))


class RangeTests(AnalyticsTestCase):
    def dates(self, now, period):
        return [p["date"] for p in self.performance(now, period)["points"]]

    def test_ranges_are_daily_calendar_months_from_the_first_trade(self):
        self.add("BUY", 1, "1.00", date(2023, 1, 15))
        now = datetime(2026, 3, 31, 12, tzinfo=timezone.utc)
        for period, start in (("1m", date(2026, 2, 28)), ("3m", date(2025, 12, 31)),
                              ("1y", date(2025, 3, 31))):
            days = self.dates(now, period)
            self.assertEqual((days[0], days[-1]), (start, date(2026, 3, 31)), period)
            self.assertEqual(len(days), (date(2026, 3, 31) - start).days + 1, period)

    def test_all_turns_weekly_past_two_years_keeping_first_and_last(self):
        self.add("BUY", 1, "1.00", date(2024, 3, 31))
        now = datetime(2026, 3, 31, 12, tzinfo=timezone.utc)
        self.assertEqual(len(self.dates(now, "all")), 731)  # Exactly two years: daily.
        days = self.dates(now + timedelta(days=2), "all")
        self.assertEqual((days[0], days[-1]), (date(2024, 3, 31), date(2026, 4, 2)))
        self.assertEqual({b - a for a, b in zip(days[1:], days[2:])}, {timedelta(days=7)})
        self.assertLessEqual(days[1] - days[0], timedelta(days=7))


if __name__ == "__main__":
    unittest.main()
