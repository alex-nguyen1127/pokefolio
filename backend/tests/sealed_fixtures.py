"""Shared sealed test helpers: synthetic answers in the real shapes. No network."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import json
from unittest.mock import patch
from uuid import uuid4

import httpx
from sqlalchemy.orm import Session

from app.models import CardPriceRecord, SealedPriceRecord, SealedProduct
from app.services.sealed_sync import SealedPriceSync, sealed_gateway
from tests.analytics_fixtures import AnalyticsTestCase, at

NOW = at(30)


def product(product_id, group_id, name, *extra, image=True):
    return {"productId": product_id, "groupId": group_id, "name": name,
            "imageUrl": f"https://images.example.test/{product_id}.jpg" if image else None,
            "extendedData": [{"name": key, "value": "x"} for key in extra]}


def price(product_id, market, kind="Normal"):
    return {"productId": product_id, "lowPrice": 1.5, "midPrice": None, "highPrice": 9,
            "marketPrice": market, "subTypeName": kind}


def envelope(results):
    return {"success": True, "errors": [], "totalItems": len(results), "results": results}


class FakeSealedSource:
    """Two groups, served through a mock transport."""

    def __init__(self):
        self.calls = []
        self.fail = {}  # Path ending -> HTTP status, bytes body or exception.
        self.stamp = "2026-06-30T20:05:00+0000"
        self.groups = [
            {"groupId": 1, "name": "SWSH09: Old Set", "publishedOn": "2025-01-01T00:00:00",
             "modifiedOn": "m1", "isSupplemental": False},
            {"groupId": 2, "name": "New Set", "publishedOn": "2026-01-01T00:00:00",
             "modifiedOn": "m1", "isSupplemental": False},
        ]
        self.products = {
            1: [product(11, 1, "Old Set Booster Box"), product(12, 1, "Testcard", "Number"),
                product(13, 1, "Code Card - Old Set", "Rarity"),
                product(14, 1, "Old Set Card Sleeves")],
            2: [product(21, 2, "New Set Elite Trainer Box", "CardText", "UPC"),
                product(22, 2, "New Set Booster Pack")],
        }
        self.prices = {
            1: [price(11, 100.5), price(12, 3)],
            2: [price(21, 40), price(22, None)],
        }

    def paths(self):
        return [url.removeprefix("https://tcgcsv.com/").removeprefix("tcgplayer/3/")
                for url in self.calls]

    def handler(self, request):
        self.calls.append(str(request.url))
        path = self.paths()[-1]
        for ending, failure in self.fail.items():
            if path.endswith(ending):
                if isinstance(failure, Exception):
                    raise failure
                if isinstance(failure, bytes):
                    return httpx.Response(200, content=failure)
                return httpx.Response(failure)
        if path == "last-updated.txt":
            return httpx.Response(200, content=self.stamp.encode())
        if path == "groups":
            body = envelope(self.groups)
        else:
            group_id, what = path.split("/")
            source = self.products if what == "products" else self.prices
            body = envelope(source.get(int(group_id), []))
        return httpx.Response(200, content=json.dumps(body).encode())


class SealedTestCase(AnalyticsTestCase):
    def setUp(self):
        super().setUp()
        self.source = FakeSealedSource()
        transport = patch("app.cards.gateway.network_transport",
                          side_effect=lambda: httpx.MockTransport(self.source.handler))
        transport.start()
        self.addCleanup(transport.stop)
        self.now_at = NOW
        self.waits = []

    def alpha(self, market):
        """Give the card every portfolio test starts with a chosen holofoil price."""
        with Session(self.engine) as session:
            session.get(CardPriceRecord, ("alpha", "test", "USD", "holofoil")).market = \
                Decimal(market)
            session.commit()

    def job(self, gateway=None):
        def wait(seconds):
            self.waits.append(seconds)
            return False

        return SealedPriceSync(
            lambda: Session(self.engine, autoflush=False), gateway or sealed_gateway(),
            clock=lambda: self.now_at, wait=wait)

    def next_update(self, days=1):
        self.now_at += timedelta(days=days)
        self.source.stamp = self.now_at.strftime("%Y-%m-%dT%H:%M:%S+0000")

    def sealed(self, product_id, market="50.00", name=None, kind="Booster Box",
               set_name="Sealed Set", set_id=None, released=date(2026, 1, 1), saved=None):
        saved = saved or at(0)
        with Session(self.engine) as session:
            session.add(SealedProduct(
                id=product_id, name=name or product_id, type=kind, set_name=set_name,
                set_id=set_id, released_on=released, last_seen_at=saved))
            session.flush()
            session.add(SealedPriceRecord(
                sealed_product_id=product_id, source="test", currency="USD",
                market=None if market is None else Decimal(market), updated_at=saved,
                saved_at=saved))
            session.commit()

    def post(self, body, expected=201):
        response = self.client.post(f"{self.base}/portfolio/transactions", json=body)
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def deal(self, kind, quantity, price=None, product_id="box", day=None, expected=201):
        body = {"sealed_product_id": product_id, "type": kind, "quantity": quantity,
                "traded_on": str(day or date(2026, 6, 1))}
        if price is not None:
            body["price_per_unit"] = price
        return self.post(body, expected)

    def pull(self, opening, card_id="alpha", quantity=1, price="0.00", printing="holofoil",
             day=None, expected=201):
        return self.post({
            "card_id": card_id, "type": "BUY", "quantity": quantity, "price_per_unit": price,
            "printing": printing, "opened_from": opening,
            "traded_on": str(day or date(2026, 6, 2))}, expected)
