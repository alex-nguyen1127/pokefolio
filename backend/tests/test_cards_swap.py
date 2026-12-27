"""The provider can be replaced by an adapter and one setting; nothing else changes."""

import ast
from datetime import datetime, timedelta, timezone
import json
from decimal import Decimal
from pathlib import Path
import re
import unittest
from unittest.mock import patch

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cards import registry
from app.cards.providers.tcgdex import TCGdexProvider
from app.cards.types import ProviderUnavailable
from app.models import (
    CardApiCache, CardExternalId, CardSetExternalId, Transaction,
)
from card_fixtures import CardApiTestCase, SecondProvider

ROOT = Path(__file__).resolve().parents[2]


class ProviderSwapTests(CardApiTestCase):
    def setUp(self):
        super().setUp()
        self.second = SecondProvider()
        registered = patch.dict(registry.PROVIDERS, {
            "second": ("Second API", lambda gateway: self.second)})
        registered.start()
        self.addCleanup(registered.stop)

    def switch(self):
        choice = patch.dict("os.environ", {"CARD_API_PROVIDER": "second"})
        choice.start()
        self.addCleanup(choice.stop)

    def test_endpoints_work_with_cursor_paging_and_no_total(self):
        self.switch()
        first = self.get("/cards?q=testmon")
        self.assertEqual([c["name"] for c in first["cards"]], ["Testmon 1", "Testmon 2"])
        self.assertEqual((first["total"], first["has_more"]), (None, True))
        third = self.get("/cards?q=testmon&page=3")
        self.assertEqual(([c["name"] for c in third["cards"]], third["total"], third["has_more"]),
                         (["Testmon 5"], 5, False))
        searches = [call for call in self.second.calls if call[0] == "search"]
        self.assertEqual([call[2] for call in searches], [None, "after-2", "after-4"])
        self.assertEqual(self.get("/cards?q=testmon&page=2")["total"], 5)
        self.assertEqual(len([c for c in self.second.calls if c[0] == "search"]), 3)
        card = self.get(f"/cards/{first['cards'][0]['id']}")
        self.assertEqual((card["data_source"], card["rarity"], card["prices"][0]["market"]),
                         ("Second API", "Sparkly", "3.00"))
        self.assertEqual([s["series"] for s in self.get("/cards/sets")["sets"]],
                         ["Series Two", "Series One"])
        self.assertEqual(self.get("/cards/filters")["rarities"], ["Sparkly"])
        self.assertEqual(self.tcgdex.calls, [])

    def test_search_names_the_provider_in_use(self):
        self.assertEqual(self.get("/cards?q=testmon")["data_source"],
                         TCGdexProvider.display_name)
        self.switch()
        self.assertEqual(self.get("/cards?q=testmon")["data_source"], "Second API")
        # Also when the answer comes from saved cards after a failure.
        self.second.error = ProviderUnavailable()
        saved = self.get("/cards?q=testmon%201")
        self.assertEqual((saved["incomplete"], saved["data_source"]), (True, "Second API"))

    def test_failure_on_a_later_cursor_page_returns_what_arrived(self):
        self.switch()
        self.get("/cards?q=testmon")
        self.second.error = ProviderUnavailable()
        result = self.get("/cards?q=testmon&page=2")
        self.assertEqual((len(result["cards"]), result["incomplete"], result["total"]),
                         (2, True, None))

    def test_later_cursor_pages_do_not_extend_freshness(self):
        self.switch()
        self.get("/cards?q=testmon")
        self.age(CardApiCache, expires_at=timedelta(hours=23))
        with Session(self.engine) as session:
            row = session.scalar(select(CardApiCache).where(CardApiCache.key.startswith("search:")))
            content = json.loads(row.content)
            content["expires"] = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
            row.content = json.dumps(content)
            session.commit()
        self.get("/cards?q=testmon&page=3")
        self.age(CardApiCache, expires_at=timedelta(hours=2))
        self.get("/cards?q=testmon")
        searches = [call for call in self.second.calls if call[0] == "search"]
        self.assertEqual([call[2] for call in searches], [None, "after-2", "after-4", None, "after-2"])

    def test_caches_are_separate_and_linked_cards_and_transactions_unchanged(self):
        before = self.get("/cards?q=testmon")
        card_id = before["cards"][0]["id"]
        self.get(f"/cards/{card_id}")
        set_id = before["cards"][0]["set_id"]
        with Session(self.engine) as session:
            session.add(Transaction(user_id=self.user_id, card_id=card_id, type="BUY",
                                    quantity=2, price_per_unit=Decimal("5.00")))
            session.commit()
        holdings = self.get(f"/users/{self.user_id}/holdings")
        history = self.get(f"/users/{self.user_id}/transactions")

        self.switch()
        unlinked = self.get(f"/cards/{card_id}")
        self.assertEqual((unlinked["stale"], unlinked["data_source"]), (True, "TCGdex"))
        self.assertEqual(self.second.calls, [])
        # What a matching tool will do when a second API is chosen.
        with Session(self.engine) as session:
            session.add_all([
                CardExternalId(provider="second", external_id="uuid:1", card_id=card_id),
                CardSetExternalId(provider="second", external_id="SET:NEW", set_id=set_id),
            ])
            session.commit()
        after = self.get("/cards?q=testmon")
        self.assertEqual((after["cards"][0]["id"], after["cards"][0]["set_id"]), (card_id, set_id))
        self.assertIn("search", [call[0] for call in self.second.calls])
        self.assertEqual(self.get(f"/users/{self.user_id}/holdings"), holdings)
        self.assertEqual(self.get(f"/users/{self.user_id}/transactions"), history)
        with Session(self.engine) as session:
            self.assertEqual(session.scalar(select(Transaction.card_id)), card_id)


class ProviderBoundaryTests(unittest.TestCase):
    ALLOWED = {"backend/app/cards/providers/tcgdex.py", "backend/app/cards/registry.py",
               "backend/app/sealed/providers/tcgcsv.py", "backend/app/sealed/registry.py"}
    SPECIFIC = re.compile(
        r"tcgdex|tcgcsv|tcgplayer|cardmarket|tcgp\b|localId|illustrator|variants_detailed", re.IGNORECASE)

    def sources(self):
        for folder, pattern in (("backend/app", "*.py"), ("backend/alembic", "*.py"),
                                ("src", "*.ts"), ("src", "*.tsx")):
            for path in (ROOT / folder).rglob(pattern):
                yield path.relative_to(ROOT).as_posix(), path.read_text()

    def test_provider_specific_code_stays_in_its_adapter(self):
        found = [name for name, text in self.sources()
                 if name not in self.ALLOWED and self.SPECIFIC.search(text)]
        self.assertEqual(found, [])

    def test_only_registration_imports_adapters_and_only_the_gateway_uses_http(self):
        adapters, clients = set(), set()
        for name, text in self.sources():
            if not name.startswith("backend/"):
                continue
            for node in ast.walk(ast.parse(text)):
                if isinstance(node, ast.Import):
                    modules = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom):
                    modules = [f"{node.module}.{alias.name}" for alias in node.names]
                else:
                    continue
                for module in modules:
                    if module.startswith("app.cards.providers."):
                        adapters.add(name)
                    if module.split(".")[0] in {"httpx", "requests", "socket", "urllib3"} or (
                            module.startswith(("urllib.request", "http.client"))):
                        clients.add(name)
        self.assertEqual(adapters, {"backend/app/cards/registry.py"})
        self.assertEqual(clients, {"backend/app/cards/gateway.py"})


if __name__ == "__main__":
    unittest.main()
