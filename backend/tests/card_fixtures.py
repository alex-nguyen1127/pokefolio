"""Shared card test helpers. Importing tests never contact a real provider."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import json
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.cards.flight import SingleFlight
from app.cards.gateway import ProviderGateway
from app.cards.provider import CardProvider
from app.cards.types import (
    CardDetail, CardPrice, CardSummary, FilterChoices, ProviderNotFound, ProviderSet,
    SearchPage, SetCatalog,
)
from app.core.config import SESSION_COOKIE_NAME
from app.db.base import Base
from app.db.session import get_session
from app.main import app
from app.models import Session as AuthSession, User

IMAGES = "https://assets.tcgdex.net/en"


def forbid_network():
    raise AssertionError("Tests must never contact a card provider")


def block_network(test):
    """Fail any attempt to open a real connection to a provider."""
    guard = patch("app.cards.gateway.network_transport", side_effect=forbid_network)
    guard.start()
    test.addCleanup(guard.stop)


def summary(external_id, name, number, set_id, set_name):
    return {"id": external_id, "name": name, "localId": number,
            "image": f"{IMAGES}/x/{set_id}/{number}"}


class FakeTcgdex:
    """Synthetic responses in the real shapes, served through a mock transport."""

    def __init__(self):
        self.calls = []
        self.fail = None  # An HTTP status, or an exception to raise.
        self.sets = [
            {"id": "old1", "name": "Old Set"}, {"id": "A1", "name": "Pocket Set"},
            {"id": "new2", "name": "New Set"}, {"id": "P-A", "name": "Pocket Promos"},
        ]
        self.matches = [
            summary("old1-4", "Testmon", "4", "old1", "Old Set"),
            summary("A1-001", "Testmon", "001", "A1", "Pocket Set"),
            summary("new2-10", "Testmon ex", "10", "new2", "New Set"),
            {"id": "new2-2", "name": "Testmon V", "localId": "2"},
            summary("P-A-005", "Testmon", "005", "P-A", "Pocket Promos"),
            summary("zzz9-1", "Testmon", "1", "zzz9", "Unlisted"),
        ]
        self.cards = {item["id"]: self.detail(item) for item in self.matches}

    def detail(self, item):
        set_id = item["id"].rsplit("-", 1)[0]
        return item | {
            "category": "Pokemon", "types": ["Fire"], "rarity": "Rare", "hp": 120,
            "illustrator": "Test Artist",
            "set": {"id": set_id, "name": next(
                (s["name"] for s in self.sets if s["id"] == set_id), "Unlisted")},
            "pricing": {"cardmarket": {"unit": "EUR", "avg": 9}, "tcgplayer": {
                "unit": "USD", "updated": "2026-12-25T14:34:05.932Z",
                "holofoil": {"productId": 1, "lowPrice": 1.5, "midPrice": 2,
                             "highPrice": 990, "marketPrice": 1019.67, "directLowPrice": 1},
                "normal": {"productId": 1, "lowPrice": 0, "midPrice": None,
                           "highPrice": None, "marketPrice": 0.1},
            }},
        }

    def paths(self):
        return [urlsplit(url).path.removeprefix("/v2/en") for url in self.calls]

    def searches(self):
        return [parse_qs(urlsplit(url).query) for url in self.calls
                if urlsplit(url).path == "/v2/en/cards"]

    def handler(self, request):
        self.calls.append(str(request.url))
        if isinstance(self.fail, Exception):
            raise self.fail
        if self.fail:
            return httpx.Response(self.fail)
        path = request.url.raw_path.decode().split("?")[0].removeprefix("/v2/en")
        if path == "/sets":
            body = self.sets
        elif path == "/series":
            body = [{"id": "base"}, {"id": "tcgp"}]
        elif path == "/series/base":
            body = {"name": "Base", "sets": [{"id": "old1"}, {"id": "new2"}]}
        elif path == "/series/tcgp":
            body = {"name": "Pocket", "sets": [{"id": "A1"}, {"id": "P-A"}]}
        elif path == "/rarities":
            body = ["Rare", "None", "One Diamond", "common", "Crown"]
        elif path == "/cards":
            body = self.matches
        else:
            body = self.cards.get(unquote(path.removeprefix("/cards/")))
            if body is None:
                return httpx.Response(404, json={"status": 404})
        return httpx.Response(200, content=json.dumps(body).encode())

    def install(self, test):
        transport = patch("app.cards.gateway.network_transport",
                          side_effect=lambda: httpx.MockTransport(self.handler))
        transport.start()
        test.addCleanup(transport.stop)
        return self


class SecondProvider(CardProvider):
    """A deliberately different API: other IDs, cursor paging and no total."""

    def __init__(self, gateway=None):
        self.calls = []
        self.error = None
        self.sets = (ProviderSet("SET:NEW", "New Set", 20), ProviderSet("SET:OLD", "Old Set", 10))
        self.cards = [
            CardSummary(f"uuid:{n}", f"Testmon {n}", str(n), "SET:NEW", "New Set",
                        f"https://images.example.test/{n}.png") for n in range(1, 6)
        ]

    def _call(self, *call):
        self.calls.append(call)
        if self.error:
            raise self.error

    def search(self, query, catalog, cursor, deadline):
        self._call("search", query, cursor)
        start = int(cursor.removeprefix("after-")) if cursor else 0
        matches = [c for c in self.cards
                   if not query.set_external_id or c.set_external_id == query.set_external_id]
        end = start + 2
        return SearchPage(tuple(matches[start:end]),
                          next_cursor=f"after-{end}" if end < len(matches) else None)

    def get_card(self, external_id, deadline):
        self._call("card", external_id)
        for card in self.cards:
            if card.external_id == external_id:
                return CardDetail(card, "Pokemon", ("Water",), "Sparkly", 60, "Other Artist", (
                    CardPrice("othermarket", "USD", "regular", market=Decimal("3.00")),
                ))
        raise ProviderNotFound

    def list_sets(self, deadline):
        self._call("sets")
        return SetCatalog(self.sets)

    def list_series(self, deadline):
        self._call("series")
        return {"SET:NEW": "Series Two", "SET:OLD": "Series One"}

    def list_filters(self, deadline):
        self._call("filters")
        return FilterChoices(("Sparkly",))


class CardApiTestCase(unittest.TestCase):
    """Real app and dependencies against disposable SQLite, with a fake provider."""

    page_size = 2
    database_url = "sqlite+pysqlite:///:memory:"

    def setUp(self):
        environment = patch.dict("os.environ", {
            "POKEFOLIO_TRUSTED_ORIGINS": "http://localhost:3000",
            "CARD_API_PROVIDER": "tcgdex", "CARD_API_CALLS_PER_MINUTE": "600",
            "CARD_API_PAGE_SIZE": str(self.page_size),
        })
        environment.start()
        self.addCleanup(environment.stop)
        self.engine = self.make_engine()
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.user_id = uuid4()
        with Session(self.engine) as session:
            session.add(User(id=self.user_id, email="cards@example.test", password_hash="unused"))
            session.add(AuthSession(
                user_id=self.user_id, token_hash=sha256(b"synthetic-card-session").hexdigest(),
                expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
            session.commit()

        def isolated_session():
            with Session(self.engine, autoflush=False) as session:
                yield session

        previous = app.dependency_overrides.copy()
        self.addCleanup(setattr, app, "dependency_overrides", previous)
        app.dependency_overrides[get_session] = isolated_session
        for name, value in (("card_gateway", ProviderGateway()), ("card_flights", SingleFlight())):
            state = patch.object(app.state, name, value)
            state.start()
            self.addCleanup(state.stop)
        guard = patch("app.db.session.get_session_factory",
                      side_effect=AssertionError("Development database must not be used"))
        guard.start()
        self.addCleanup(guard.stop)
        self.tcgdex = FakeTcgdex().install(self)
        self.client = self.make_client()

    def make_engine(self):
        return create_engine(self.database_url, connect_args={"check_same_thread": False},
                             poolclass=StaticPool)

    def make_client(self, authenticated=True):
        client = TestClient(app, headers={"Origin": "http://localhost:3000"})
        self.addCleanup(client.close)
        if authenticated:
            client.cookies.set(SESSION_COOKIE_NAME, "synthetic-card-session")
        return client

    def get(self, path, expected=200):
        response = self.client.get(path)
        self.assertEqual(response.status_code, expected, path)
        return response.json()

    def count(self, model):
        with Session(self.engine) as session:
            return session.scalar(select(func.count()).select_from(model))

    def age(self, model, **values):
        with Session(self.engine) as session:
            for row in session.scalars(select(model)):
                for name, delta in values.items():
                    if getattr(row, name) is not None:
                        setattr(row, name, getattr(row, name) - delta)
            session.commit()
