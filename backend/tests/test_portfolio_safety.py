"""Origin checks, literal search text, tied sorting and refresh without an open transaction."""

import unittest
from unittest.mock import patch

from sqlalchemy import event

from app.main import app
from app.models import Transaction
from tests.test_portfolio_endpoints import PortfolioTestCase, day


class PortfolioSafetyTests(PortfolioTestCase):
    def test_unsafe_requests_need_an_origin(self):
        buy = self.trade("BUY", 1, "1.00")
        del self.client.headers["Origin"]
        body = {"card_id": "alpha", "type": "BUY", "quantity": 1, "price_per_unit": "1.00"}
        for headers in ({}, {"Origin": "null"}, {"Origin": "https://example.com"}):
            for method, path, extra in (
                ("POST", "transactions", {"json": body}),
                ("POST", "portfolio/refresh-prices", {}),
                ("DELETE", f"transactions/{buy['id']}", {}),
            ):
                with self.subTest(method=method, path=path, headers=headers):
                    response = self.client.request(
                        method, f"{self.base}/{path}", headers=headers, **extra)
                    self.assertEqual(response.status_code, 403)
        self.assertEqual((self.count(Transaction), self.tcgdex.calls), (1, []))

    def test_wildcards_in_search_text_are_literal(self):
        self.card("odd", "100%_Mon")
        self.trade("BUY", 1, "1.00")
        self.trade("BUY", 1, "1.00", "odd")
        for query in ("%25", "_", "0%25_M"):
            with self.subTest(query):
                self.assertEqual(
                    [h["card_id"] for h in self.portfolio(f"?q={query}")["holdings"]], ["odd"])
                history = self.get(f"{self.base}/portfolio/history?q={query}")
                self.assertEqual([t["card_id"] for t in history["transactions"]], ["odd"])

    def test_tied_and_unpriced_holdings_page_without_gaps_or_repeats(self):
        for number in range(30):
            prices = {"normal": "1.00"} if number % 2 else None
            self.card(f"t{number:02}", "Same", prices)
            self.trade("BUY", 1, "1.00", f"t{number:02}", traded_on=day(-1),
                       **({"printing": "normal"} if prices else {}))
        for sort in ("value", "profit", "name", "quantity", "date"):
            for order in ("asc", "desc"):
                with self.subTest(sort=sort, order=order):
                    ids = [h["card_id"] for page in (1, 2) for h in self.portfolio(
                        f"?sort={sort}&order={order}&page={page}")["holdings"]]
                    self.assertEqual((len(ids), len(set(ids))), (30, 30))
                    if sort in ("value", "profit"):
                        self.assertEqual(ids[15:], [f"t{n:02}" for n in range(0, 30, 2)])

    def test_no_transaction_is_open_during_a_provider_call(self):
        from app.models import CardExternalId
        from sqlalchemy.orm import Session

        state = patch.object(app.state, "card_refresh_failures", {})
        state.start()
        self.addCleanup(state.stop)
        with Session(self.engine) as session:
            session.add(CardExternalId(
                provider="tcgdex", external_id="old1-4", card_id="alpha"))
            session.commit()
        self.trade("BUY", 1, "1.00")
        open_now, during_calls, begun = [0], [], []

        def begin(connection):
            open_now[0] += 1
            begun.append(True)

        def end(connection):
            open_now[0] -= 1

        for name, listener in (("begin", begin), ("commit", end), ("rollback", end)):
            event.listen(self.engine, name, listener)
        original = self.tcgdex.handler

        def handler(request):
            during_calls.append(open_now[0])
            return original(request)

        self.tcgdex.handler = handler
        response = self.client.post(f"{self.base}/portfolio/refresh-prices")
        self.assertEqual(response.json(), {"updated": 1, "failed": 0, "remaining": 0})
        self.assertTrue(begun and during_calls)
        self.assertEqual(set(during_calls), {0})


if __name__ == "__main__":
    unittest.main()
