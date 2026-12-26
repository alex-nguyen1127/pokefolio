"""Independent acceptance checks for part 1; no provider or development database."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
import os
from pathlib import Path
import re
import threading
import unittest
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.cards import registry
from app.db.session import get_session
from app.main import app
from app.models import Card, CardApiCache, CardExternalId, CardSetExternalId, Transaction
from card_fixtures import CardApiTestCase, SecondProvider


class CardAcceptanceTests(CardApiTestCase):
    def test_reserved_characters_reach_the_provider_as_one_name_filter(self):
        for query, expected in (
            ("a%26rarity%3Deq%3ARare", "like:a&rarity=eq:Rare"),
            ("ab%23cd", "like:ab#cd"),
            ("100%2525", "like:100%25"),
            ("a%2Bb", "like:a+b"),
            ("not%3Apikachu", "like:not:pikachu"),
            ("eq%3Apikachu", "like:eq:pikachu"),
            ("ab%7Ccd%2Cef%2Agh", "like:ab cd ef gh"),
            ("n%E2%80%99s", "like:n's|n’s"),
            ("poke%CC%81mon", "like:pokemon|pokémon"),
        ):
            with self.subTest(query=query):
                self.get(f"/cards?q={query}")
                self.assertEqual(self.tcgdex.searches()[-1], {"name": [expected]})

    def test_freshness_boundaries_and_cached_later_pages(self):
        card_id = self.get("/cards?type=Fire")["cards"][0]["id"]
        self.tcgdex.cards["new2-2"].pop("pricing")
        self.get(f"/cards/{card_id}")
        almost, past = timedelta(hours=23, minutes=59), timedelta(minutes=2)
        for model, column in ((CardApiCache, "expires_at"), (Card, "checked_at")):
            self.age(model, **{column: almost})
        self.get("/cards?type=Fire&page=2")
        self.get(f"/cards/{card_id}")
        self.assertEqual((len(self.tcgdex.searches()), self.tcgdex.paths().count("/cards/new2-2")),
                         (1, 1))
        for model, column in ((CardApiCache, "expires_at"), (Card, "checked_at")):
            self.age(model, **{column: past})
        self.get("/cards?type=Fire")
        self.get(f"/cards/{card_id}")
        self.get(f"/cards/{card_id}")
        self.assertEqual((len(self.tcgdex.searches()), self.tcgdex.paths().count("/cards/new2-2")),
                         (2, 2))

    def test_pause_after_429_stops_calls_and_saved_data_is_marked(self):
        card_id = self.get("/cards?q=testmon")["cards"][0]["id"]
        self.tcgdex.fail = 429
        self.assertTrue(self.get(f"/cards/{card_id}")["stale"])
        self.tcgdex.fail = None
        calls = len(self.tcgdex.calls)
        self.assertTrue(self.get(f"/cards/{card_id}")["stale"])
        self.assertTrue(self.get("/cards?q=testm")["incomplete"])
        self.assertEqual(len(self.tcgdex.calls), calls)

    def test_linked_card_refreshes_from_another_provider_without_changing_transactions(self):
        card_id = self.get("/cards?q=testmon")["cards"][0]["id"]
        self.get(f"/cards/{card_id}")
        with Session(self.engine) as session:
            session.add(Transaction(user_id=self.user_id, card_id=card_id, type="BUY",
                                    quantity=2, price_per_unit=Decimal("5.00")))
            session.add(CardExternalId(provider="second", external_id="uuid:1", card_id=card_id))
            session.commit()
        history = self.get(f"/users/{self.user_id}/transactions")
        second = SecondProvider()
        with patch.dict(registry.PROVIDERS, {"second": ("Second API", lambda gateway: second)}), \
                patch.dict("os.environ", {"CARD_API_PROVIDER": "second"}):
            self.age(Card, checked_at=timedelta(hours=25))
            card = self.get(f"/cards/{card_id}")
        self.assertEqual((card["id"], card["data_source"], card["stale"]),
                         (card_id, "Second API", False))
        self.assertEqual([(p["source"], p["market"]) for p in card["prices"]],
                         [("othermarket", "3.00")])
        self.assertEqual(second.calls, [("card", "uuid:1")])
        self.assertEqual(self.get(f"/users/{self.user_id}/transactions"), history)

    def test_set_filter_uses_the_configured_providers_set_id(self):
        set_id = self.get("/cards?q=testmon")["cards"][0]["set_id"]
        with Session(self.engine) as session:
            session.add(CardSetExternalId(provider="second", external_id="SET:NEW", set_id=set_id))
            session.commit()
        second = SecondProvider()
        with patch.dict(registry.PROVIDERS, {"second": ("Second API", lambda gateway: second)}), \
                patch.dict("os.environ", {"CARD_API_PROVIDER": "second"}):
            self.assertEqual(self.get(f"/cards?set={set_id}")["cards"][0]["set_id"], set_id)
        # Cursor paging takes more than one call; every one must use the second ID.
        self.assertEqual({call[1].set_external_id for call in second.calls if call[0] == "search"},
                         {"SET:NEW"})


class PriceFieldBoundaryTests(unittest.TestCase):
    def test_provider_price_fields_stay_in_the_adapter(self):
        fields = re.compile(r"lowPrice|midPrice|highPrice|marketPrice|productId|holofoil")
        root = Path(__file__).resolve().parents[2]
        found = [path.relative_to(root).as_posix()
                 for folder in ("backend/app", "backend/alembic", "src")
                 for path in (root / folder).rglob("*")
                 if path.suffix in {".py", ".ts", ".tsx"} and path.name not in ("tcgdex.py", "tcgcsv.py")
                 and fields.search(path.read_text())]
        self.assertEqual(found, [])


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLCardEndpointTests(CardApiTestCase):
    """Endpoints on a disposable schema, with sessions configured as in production."""

    def make_engine(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "cardapi_" + uuid4().hex
        admin = create_engine(url, hide_parameters=True, connect_args={"connect_timeout": 5})
        self.addCleanup(admin.dispose)
        with admin.begin() as connection:
            self.assertEqual(connection.scalar(text("SELECT current_database()")),
                             "pokefolio_test")
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))

        def remove_test_schema():
            with admin.begin() as connection:
                connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))

        self.addCleanup(remove_test_schema)
        return create_engine(
            url, hide_parameters=True,
            connect_args={"connect_timeout": 5, "options":
                          f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=8000"},
        )

    def setUp(self):
        class UserFirstSession(Session):
            """PostgreSQL enforces the foreign key, so save the user before its session."""

            def add(self, instance, *args, **kwargs):
                self.flush()
                super().add(instance, *args, **kwargs)

        with patch("card_fixtures.Session", UserFirstSession):
            super().setUp()
        factory = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

        def production_like_session():
            with factory() as session:
                yield session

        app.dependency_overrides[get_session] = production_like_session

    def together(self, path):
        clients = [self.make_client() for _ in range(5)]
        with ThreadPoolExecutor(max_workers=5) as executor:
            responses = list(executor.map(lambda client: client.get(path), clients, timeout=30))
        self.assertEqual([r.status_code for r in responses], [200] * 5)
        return responses[0].json()

    def test_simultaneous_requests_make_one_call_with_no_open_transaction(self):
        checked_out, seen, original = [], [], self.tcgdex.handler
        event.listen(self.engine, "checkout", lambda *args: checked_out.append(1))
        event.listen(self.engine, "checkin", lambda *args: checked_out.pop())

        def slow(request):
            threading.Event().wait(0.2)
            seen.append(len(checked_out))
            return original(request)

        self.tcgdex.handler = slow
        card_id = self.together("/cards?q=testmon")["cards"][0]["id"]
        self.assertEqual(len(self.tcgdex.searches()), 1)
        self.together(f"/cards/{card_id}")
        self.assertEqual(self.tcgdex.paths().count("/cards/new2-2"), 1)
        self.assertEqual(self.count(CardExternalId), 2)
        # Waiting requests may briefly read the database; a lone caller must hold nothing.
        self.tcgdex.handler = lambda request: (seen.clear(), seen.append(len(checked_out)),
                                               original(request))[2]
        self.get("/cards?q=other")
        self.assertEqual(seen, [0])

    def test_filters_and_saved_card_fallback(self):
        sets = self.get("/cards/sets")["sets"]
        card_id = self.get("/cards?q=testmon")["cards"][0]["id"]
        self.get(f"/cards/{card_id}")
        self.tcgdex.fail = 500
        result = self.get(f"/cards?q=TEST&set={sets[0]['id']}&rarity=Rare&category=Pokemon&type=Fire")
        self.assertEqual(([c["id"] for c in result["cards"]], result["incomplete"]),
                         ([card_id], True))
        self.assertEqual(self.get("/cards/filters")["rarities"], ["Rare"])


if __name__ == "__main__":
    unittest.main()
