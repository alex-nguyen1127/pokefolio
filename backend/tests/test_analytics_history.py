"""Every successful price check adds to history and changes nothing earlier."""

from datetime import datetime, timedelta, timezone
import unittest

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cards.service import CardService
from app.cards.types import ProviderUnavailable
from app.models import Card, CardApiCache, CardPriceHistory, CardPriceRecord
from tests.card_fixtures import CardApiTestCase


class PriceHistoryTests(CardApiTestCase):
    def setUp(self):
        super().setUp()
        self.card_id = self.get("/cards?q=testmon")["cards"][0]["id"]

    def history(self):
        with Session(self.engine) as session:
            return [(row.printing, None if row.market is None else str(row.market),
                     row.source, row.currency, row.saved_at)
                    for row in session.scalars(select(CardPriceHistory).order_by(
                        CardPriceHistory.id))]

    def open(self):
        self.age(Card, checked_at=timedelta(hours=25))
        return self.get(f"/cards/{self.card_id}")

    def test_each_check_adds_rows_and_keeps_earlier_ones(self):
        self.assertEqual(self.history(), [])
        card = self.open()
        first = self.history()
        self.assertEqual(sorted((p, m) for p, m, *_ in first),
                         sorted((p["printing"], p["market"]) for p in card["prices"]))
        self.assertEqual(len(first), self.count(CardPriceRecord))
        self.get(f"/cards/{self.card_id}")  # Still fresh: no check, no rows.
        self.assertEqual(self.history(), first)
        self.open()
        self.assertEqual(self.history()[:len(first)], first)
        self.assertEqual(len(self.history()), 2 * len(first))
        with Session(self.engine) as session:
            latest = session.scalar(select(CardPriceHistory).order_by(CardPriceHistory.id.desc()))
            self.assertEqual(latest.saved_at, session.get(Card, self.card_id).checked_at)
            self.assertIsNotNone(latest.updated_at)

    def test_vanished_prices_record_null(self):
        self.open()
        printings = {row[0] for row in self.history()}
        for card in self.tcgdex.cards.values():
            card["pricing"] = {}
        self.open()
        added = self.history()[len(printings):]
        self.assertEqual(({row[0] for row in added}, {row[1] for row in added}), (printings, {None}))
        self.assertEqual(self.count(CardPriceRecord), 0)

    def test_a_failed_check_adds_nothing(self):
        self.tcgdex.fail = 500
        self.assertTrue(self.open()["stale"])
        self.assertEqual(self.history(), [])

    def test_price_and_history_are_saved_together_or_not_at_all(self):
        from unittest.mock import patch
        self.open()
        before = self.history(), self.count(CardPriceRecord)
        with patch("app.cards.storage._record_history", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.open()
        self.assertEqual((self.history(), self.count(CardPriceRecord)), before)

    def test_refresh_due_checks_a_card_that_card_would_leave(self):
        now = datetime(2026, 6, 2, 1, tzinfo=timezone.utc)
        midnight = now.replace(hour=0)
        with Session(self.engine) as session:
            session.get(Card, self.card_id).checked_at = now - timedelta(hours=2)
            session.commit()
        calls = len(self.tcgdex.calls)
        external = self.external_id()
        with Session(self.engine, autoflush=False) as session:
            service = self.service(session, now)
            service.card(self.card_id)
            self.assertEqual(len(self.tcgdex.calls), calls)
            service.refresh_due(self.card_id, external, midnight)
            self.assertEqual(len(self.tcgdex.calls), calls + 1)
            service.refresh_due(self.card_id, external, midnight)
            self.assertEqual(len(self.tcgdex.calls), calls + 1)
        self.tcgdex.fail = 500
        with Session(self.engine, autoflush=False) as session:
            with self.assertRaises(ProviderUnavailable):
                self.service(session, now).refresh_due(
                    self.card_id, external, now + timedelta(days=1))

    def external_id(self):
        from app.models import CardExternalId
        with Session(self.engine) as session:
            return session.scalar(select(CardExternalId.external_id).where(
                CardExternalId.card_id == self.card_id))

    def service(self, session, now):
        from app.cards.registry import configured_provider
        from app.main import app
        key, provider = configured_provider(app.state.card_gateway)
        return CardService(session, key, provider, app.state.card_flights, 2, clock=lambda: now)


if __name__ == "__main__":
    unittest.main()
