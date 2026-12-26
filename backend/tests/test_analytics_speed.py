"""500 holdings, 5,000 transactions and a year of daily prices answer in time."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from time import perf_counter
import unittest
from uuid import uuid4

from sqlalchemy import insert

from app.models import Card, CardPriceHistory, CardPriceRecord, Transaction
from tests.analytics_fixtures import AnalyticsTestCase


class AnalyticsSpeedTests(AnalyticsTestCase):
    def test_a_large_portfolio_answers_in_under_two_seconds(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        cards = [f"c{n:03d}" for n in range(500)]
        with self.engine.begin() as connection:
            connection.execute(insert(Card), [{
                "id": c, "name": c, "set_name": f"Set {n % 20}", "set_id": f"s{n % 20}",
                "card_number": str(n)} for n, c in enumerate(cards)])
            connection.execute(insert(Transaction), [{
                "id": uuid4(), "user_id": self.user_id, "card_id": c,
                "type": "SELL" if n % 4 == 3 else "BUY", "quantity": 1,
                "price_per_unit": Decimal("3.33"), "printing": "holofoil",
                "traded_on": (now - timedelta(days=364 - n * 36)).date(),
                "created_at": now} for c in cards for n in range(10)])
            connection.execute(insert(CardPriceRecord), [{
                "card_id": c, "source": "test", "currency": "USD", "printing": "holofoil",
                "market": Decimal("4.00")} for c in cards])
            for back in range(365):
                connection.execute(insert(CardPriceHistory), [{
                    "card_id": c, "source": "test", "currency": "USD", "printing": "holofoil",
                    "market": Decimal(1 + (back + n) % 50), "saved_at": now - timedelta(days=back)}
                    for n, c in enumerate(cards)])
        for path, expected in (("performance?range=1y&tz=America/New_York", 364),
                               ("performance?range=all&tz=Asia/Kolkata", 364),
                               ("breakdown", None)):
            started = perf_counter()
            result = self.get(f"{self.base}/analytics/{path}")
            seconds = perf_counter() - started
            print(f"\n{path.split('&')[0]}: {seconds:.2f}s", end=" ")
            self.assertLess(seconds, 2, path)
            if expected:
                self.assertGreaterEqual(len(result["points"]), expected)
            else:
                self.assertEqual(result["owned_count"], 500)


if __name__ == "__main__":
    unittest.main()
