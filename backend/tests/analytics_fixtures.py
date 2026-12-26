"""Shared helpers for analytics tests: trades and price checks at chosen times."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.types import CardDetail, CardPrice, CardSummary
from app.models import Card, Transaction
from app.services.analytics import get_performance
from tests.test_portfolio_endpoints import PortfolioTestCase

START = date(2026, 6, 1)
FIELDS = ("total_cost", "priced_cost", "realized_profit", "value", "total_profit",
          "unpriced_count", "estimated")


def at(offset, hour=12):
    """UTC time on the day ``offset`` days after START."""
    return datetime(2026, 6, 1, hour, tzinfo=timezone.utc) + timedelta(days=offset)


def on(offset):
    return START + timedelta(days=offset)


class AnalyticsTestCase(PortfolioTestCase):
    def plain_card(self, card_id, name="Mon", set_id="s1", set_name="First Set", rarity=None):
        self.card(card_id, name, set_id=set_id, set_name=set_name)
        with Session(self.engine) as session:
            session.get(Card, card_id).rarity = rarity
            session.commit()

    def check(self, card_id, when, prices, source="test"):
        """One successful price check, saved the way the card service saves it."""
        with Session(self.engine, autoflush=False) as session:
            with session.begin():
                card = session.get(Card, card_id)
                summary = CardSummary(card_id, card.name, card.card_number, "x", card.set_name)
                set_id, rarity = card.set_id, card.rarity
            storage.save_detail(session, "tcgdex", card_id, CardDetail(
                summary, rarity=rarity, prices=tuple(
                    CardPrice(source, "USD", printing,
                              market=None if market is None else Decimal(market))
                    for printing, market in prices.items())), set_id, when)

    def add(self, kind, quantity, price, day, card_id="alpha", printing="holofoil", user=None):
        self.sequence = getattr(self, "sequence", 0) + 1
        with Session(self.engine) as session:
            session.add(Transaction(
                user_id=user or self.user_id, card_id=card_id, type=kind, quantity=quantity,
                price_per_unit=Decimal(price), printing=printing, traded_on=day,
                created_at=at(0) + timedelta(seconds=self.sequence)))
            session.commit()

    def performance(self, now, period="all", zone="UTC", user=None):
        with Session(self.engine) as session:
            return get_performance(session, user or self.user_id, period, ZoneInfo(zone), now)

    def rows(self, result):
        return {point["date"]: tuple(
            str(point[f]) if isinstance(point[f], Decimal) else point[f] for f in FIELDS)
            for point in result["points"]}
