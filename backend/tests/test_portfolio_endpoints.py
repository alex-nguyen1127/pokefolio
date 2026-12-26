"""Portfolio endpoints against disposable SQLite and a fake card provider."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import unittest
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.cards.gateway import ProviderGateway
from app.core.config import SESSION_COOKIE_NAME
from app.main import app
from app.models import (
    Card, CardExternalId, CardPriceRecord, Session as AuthSession, Transaction, User,
)
from tests.card_fixtures import CardApiTestCase


def day(offset):
    return (datetime.now(timezone.utc).date() + timedelta(days=offset)).isoformat()


class PortfolioTestCase(CardApiTestCase):
    def setUp(self):
        super().setUp()
        self.other_id = uuid4()
        with Session(self.engine) as session:
            session.add(User(id=self.other_id, email="other@example.test", password_hash="unused"))
            session.add(AuthSession(
                user_id=self.other_id, token_hash=sha256(b"synthetic-other").hexdigest(),
                expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
            session.commit()
        self.base = f"/users/{self.user_id}"
        self.card("alpha", "Alphamon", {"holofoil": "100.00", "normal": "2.00"})

    def card(self, card_id, name, prices=None, set_id="s1", set_name="First Set", number="1"):
        with Session(self.engine) as session:
            session.add(Card(id=card_id, name=name, set_id=set_id, set_name=set_name,
                             card_number=number))
            session.flush()
            session.add_all(CardPriceRecord(
                card_id=card_id, source="test", currency="USD", printing=printing,
                market=Decimal(market)) for printing, market in (prices or {}).items())
            session.commit()

    def trade(self, kind, quantity, price, card_id="alpha", expected=201, **fields):
        response = self.client.post(f"{self.base}/transactions", json={
            "card_id": card_id, "type": kind, "quantity": quantity,
            "price_per_unit": price, **fields})
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def delete(self, transaction_id, expected=204):
        response = self.client.delete(f"{self.base}/transactions/{transaction_id}")
        self.assertEqual(response.status_code, expected, response.text)

    def portfolio(self, query=""):
        return self.get(f"{self.base}/portfolio{query}")


class PortfolioWriteTests(PortfolioTestCase):
    def test_printing_and_date_are_saved_and_default(self):
        dated = self.trade("BUY", 1, "1.00", printing="holofoil", traded_on=day(-30))
        self.assertEqual((dated["printing"], dated["traded_on"]), ("holofoil", day(-30)))
        plain = self.trade("BUY", 1, "1.00")
        self.assertEqual((plain["printing"], plain["traded_on"]), (None, day(0)))

    def test_future_dates_and_unknown_printings_are_rejected(self):
        self.trade("BUY", 1, "1.00", traded_on=day(1))  # Time zones ahead of the server.
        self.trade("BUY", 1, "1.00", traded_on=day(2), expected=422)
        for printing in ("reverse-holofoil", ""):
            self.trade("BUY", 1, "1.00", printing=printing, expected=422)
        self.assertEqual(self.count(Transaction), 1)

    def test_each_printing_is_sold_separately(self):
        self.trade("BUY", 2, "1.00", printing="holofoil")
        self.trade("SELL", 1, "1.00", expected=409)
        self.trade("SELL", 1, "1.00", printing="normal", expected=409)
        self.trade("SELL", 2, "1.00", printing="holofoil")

    def test_backdated_sales_cannot_go_below_zero_on_any_date(self):
        self.trade("BUY", 1, "1.00", traded_on=day(-5))
        self.trade("SELL", 1, "1.00", traded_on=day(-6), expected=409)
        self.trade("SELL", 1, "1.00", traded_on=day(-1))
        self.trade("BUY", 1, "1.00")
        # One copy is owned now, but the sale a day ago already used the earlier one.
        self.trade("SELL", 1, "1.00", traded_on=day(-3), expected=409)
        self.trade("SELL", 1, "1.00")

    def test_delete_is_refused_while_sales_depend_on_it(self):
        buy = self.trade("BUY", 1, "1.00", traded_on=day(-5))
        sell = self.trade("SELL", 1, "2.00", traded_on=day(-4))
        self.trade("BUY", 1, "1.00")
        self.delete(buy["id"], 409)
        self.delete(sell["id"])
        self.delete(buy["id"])
        self.delete(buy["id"], 404)
        self.assertEqual(self.count(Transaction), 1)

    def test_deleting_needs_a_trusted_origin(self):
        buy = self.trade("BUY", 1, "1.00")
        response = self.client.delete(f"{self.base}/transactions/{buy['id']}",
                                      headers={"Origin": "https://example.com"})
        self.assertEqual((response.status_code, self.count(Transaction)), (403, 1))


class PortfolioReadTests(PortfolioTestCase):
    def test_worked_example_totals_and_unpriced_holdings(self):
        self.trade("BUY", 2, "75.00", printing="holofoil", traded_on=day(-3))
        self.trade("BUY", 1, "85.00", printing="holofoil", traded_on=day(-2))
        self.trade("SELL", 1, "100.00", printing="holofoil", traded_on=day(-1))
        self.trade("BUY", 3, "4.00")  # Not specified, so it has no market price.
        result = self.portfolio()
        priced, unpriced = result["holdings"]
        self.assertEqual(
            [priced[f] for f in ("printing", "quantity", "average_cost", "cost",
                                 "realized_profit", "market_price", "value",
                                 "unrealized_profit")],
            ["holofoil", 2, "78.33", "156.67", "21.67", "100.00", "200.00", "43.33"])
        self.assertEqual(
            [unpriced[f] for f in ("printing", "market_price", "value", "unrealized_profit")],
            [None, None, None, None])
        self.assertEqual(result["totals"], {
            "value": "200.00", "priced_cost": "156.67", "unrealized_profit": "43.33",
            "realized_profit": "21.67", "unpriced_count": 1, "unpriced_cost": "12.00"})

    def test_empty_and_wholly_unpriced_totals(self):
        self.assertEqual(self.portfolio()["totals"]["value"], "0.00")
        self.trade("BUY", 1, "5.00")
        totals = self.portfolio()["totals"]
        self.assertEqual((totals["value"], totals["unrealized_profit"]), (None, None))

    def test_sold_out_holdings_keep_realized_profit_and_their_page(self):
        self.trade("BUY", 1, "5.00")
        self.trade("SELL", 1, "8.00")
        result = self.portfolio()
        self.assertEqual((result["holdings"], result["total"], result["sets"]), ([], 0, []))
        self.assertEqual(result["totals"]["realized_profit"], "3.00")
        held = self.get(f"{self.base}/portfolio/alpha")
        self.assertEqual(held["known_printings"], ["holofoil", "normal"])
        only = held["holdings"][0]
        self.assertEqual((only["quantity"], only["average_cost"], only["cost"], only["value"]),
                         (0, None, "0.00", "0.00"))
        self.assertEqual([t["type"] for t in only["transactions"]], ["SELL", "BUY"])
        self.get(f"{self.base}/portfolio/missing", 404)

    def test_search_set_filter_sorting_and_paging(self):
        self.card("beta", "Betamon", {"normal": "500.00"}, "s2", "Second Set", "7")
        self.card("old", "Pokémon Old", set_id=None, set_name="Legacy")
        self.trade("BUY", 5, "1.00", printing="normal", traded_on=day(-9))
        self.trade("BUY", 1, "1.00", "beta", printing="normal", traded_on=day(-1))
        self.trade("BUY", 2, "1.00", "old", traded_on=day(-20))

        def ids(query=""):
            return [h["card_id"] for h in self.portfolio(query)["holdings"]]

        self.assertEqual(ids(), ["beta", "alpha", "old"])
        self.assertEqual(ids("?order=asc"), ["alpha", "beta", "old"])  # Unpriced stays last.
        self.assertEqual(ids("?sort=profit"), ["beta", "alpha", "old"])
        self.assertEqual(ids("?sort=name&order=asc"), ["alpha", "beta", "old"])
        self.assertEqual(ids("?sort=quantity"), ["alpha", "old", "beta"])
        self.assertEqual(ids("?sort=date"), ["beta", "alpha", "old"])
        self.assertEqual(ids("?q=pokemon"), ["old"])
        self.assertEqual(ids("?set=s2"), ["beta"])
        self.assertEqual(ids("?set=name:Legacy"), ["old"])
        filtered = self.portfolio("?q=beta")
        self.assertEqual((filtered["total"], filtered["owned_count"]), (1, 3))
        self.assertEqual(filtered["totals"], self.portfolio()["totals"])
        self.assertEqual([s["id"] for s in filtered["sets"]], ["s1", "name:Legacy", "s2"])
        for bad in ("?sort=other", "?order=up", "?page=0"):
            self.get(f"{self.base}/portfolio{bad}", 422)

        for number in range(25):
            self.card(f"p{number:02}", f"Page {number:02}")
            self.trade("BUY", 1, "1.00", f"p{number:02}")
        first = self.portfolio("?q=page&sort=name&order=asc")
        second = self.portfolio("?q=page&sort=name&order=asc&page=2")
        self.assertEqual((first["total"], len(first["holdings"]), len(second["holdings"])),
                         (25, 24, 1))
        self.assertEqual(second["holdings"][0]["card_id"], "p24")

    def test_list_uses_a_fixed_number_of_queries(self):
        def queries():
            seen = []
            record = lambda *args: seen.append(args[2])
            event.listen(self.engine, "before_cursor_execute", record)
            try:
                self.portfolio()
            finally:
                event.remove(self.engine, "before_cursor_execute", record)
            return len(seen)

        self.trade("BUY", 1, "1.00")
        few = queries()
        for number in range(5):
            self.card(f"more{number}", "More", {"normal": "1.00"})
            self.trade("BUY", 1, "1.00", f"more{number}", printing="normal")
        self.assertEqual(queries(), few)

    def test_history_has_card_details_and_filters(self):
        self.card("beta", "Betamon", set_name="Second Set", number="77")
        self.trade("BUY", 2, "1.00", traded_on=day(-10))
        self.trade("SELL", 1, "1.00", traded_on=day(-2))
        self.trade("BUY", 1, "1.00", "beta", traded_on=day(-5))

        def found(query):
            body = self.get(f"{self.base}/portfolio/history{query}")
            return body["total"], [t["traded_on"] for t in body["transactions"]]

        self.assertEqual(found(""), (3, [day(-2), day(-5), day(-10)]))
        item = self.get(f"{self.base}/portfolio/history?q=betamon")["transactions"][0]
        self.assertEqual((item["card_name"], item["set_name"], item["card_number"]),
                         ("Betamon", "Second Set", "77"))
        self.assertEqual(found("?q=second%20set"), (1, [day(-5)]))
        self.assertEqual(found("?type=SELL"), (1, [day(-2)]))
        self.assertEqual(found("?card_id=alpha&limit=1&offset=1"), (2, [day(-10)]))
        self.assertEqual(found(f"?from={day(-5)}&to={day(-3)}"), (1, [day(-5)]))
        self.get(f"{self.base}/portfolio/history?type=OTHER", 422)
        self.get(f"{self.base}/portfolio/history?from=yesterday", 422)

    def test_plain_transaction_list_adds_only_printing_and_date(self):
        self.trade("BUY", 1, "1.00", printing="holofoil")
        item = self.get(f"{self.base}/transactions")["transactions"][0]
        self.assertEqual(set(item), {
            "id", "user_id", "card_id", "type", "quantity", "price_per_unit",
            "transacted_at", "created_at", "printing", "traded_on"})

    def test_totals_add_up_the_rounded_holdings(self):
        # Each holding costs 0.005 after selling half, which rounds up to 0.01.
        for card_id in ("alpha", "beta"):
            if card_id == "beta":
                self.card("beta", "Betamon", {"holofoil": "1.00"})
            self.trade("BUY", 1, "0.00", card_id, printing="holofoil")
            self.trade("BUY", 1, "0.01", card_id, printing="holofoil")
            self.trade("SELL", 1, "0.00", card_id, printing="holofoil")
        result = self.portfolio()
        for total, field in (("value", "value"), ("priced_cost", "cost"),
                             ("unrealized_profit", "unrealized_profit"),
                             ("realized_profit", "realized_profit")):
            with self.subTest(total):
                self.assertEqual(Decimal(result["totals"][total]),
                                 sum(Decimal(h[field]) for h in result["holdings"]))
        for held in result["holdings"]:
            self.assertEqual(Decimal(held["value"]) - Decimal(held["cost"]),
                             Decimal(held["unrealized_profit"]))
        self.assertEqual(result["totals"]["priced_cost"], "0.02")


class PortfolioOwnershipTests(PortfolioTestCase):
    def test_another_users_data_cannot_be_read_or_deleted(self):
        buy = self.trade("BUY", 1, "1.00")
        self.client.cookies.set(SESSION_COOKIE_NAME, "synthetic-other")
        other = f"/users/{self.other_id}"
        for path in (f"{self.base}/portfolio", f"{self.base}/portfolio/alpha",
                     f"{self.base}/portfolio/history"):
            self.get(path, 403)
        self.assertEqual(self.client.delete(f"{self.base}/transactions/{buy['id']}").status_code, 403)
        self.assertEqual(self.client.post(f"{self.base}/portfolio/refresh-prices").status_code, 403)
        # Their own path with someone else's transaction ID.
        self.assertEqual(self.client.delete(f"{other}/transactions/{buy['id']}").status_code, 404)
        self.assertEqual(self.get(f"{other}/portfolio")["holdings"], [])
        self.get(f"{other}/portfolio/alpha", 404)
        self.assertEqual(self.get(f"{other}/portfolio/history?card_id=alpha")["total"], 0)
        self.assertEqual((self.count(Transaction), self.tcgdex.calls), (1, []))

    def test_signed_out_requests_are_refused(self):
        self.client.cookies.clear()
        self.get(f"{self.base}/portfolio", 401)
        self.get(f"{self.base}/portfolio/alpha", 401)
        self.get(f"{self.base}/portfolio/history", 401)
        self.assertEqual(self.client.delete(f"{self.base}/transactions/{uuid4()}").status_code, 401)
        self.assertEqual(self.client.post(f"{self.base}/portfolio/refresh-prices").status_code, 401)
        self.assertEqual(self.tcgdex.calls, [])


class PortfolioRefreshTests(PortfolioTestCase):
    def setUp(self):
        super().setUp()
        state = patch.object(app.state, "card_refresh_failures", {})
        state.start()
        self.addCleanup(state.stop)

    def linked(self, card_id, external_id, checked_hours=None):
        self.card(card_id, "Linked", {"holofoil": "3.00"})
        with Session(self.engine) as session:
            session.add(CardExternalId(
                provider="tcgdex", external_id=external_id, card_id=card_id))
            if checked_hours is not None:
                session.get(Card, card_id).checked_at = (
                    datetime.now(timezone.utc) - timedelta(hours=checked_hours))
            session.commit()

    def refresh(self):
        response = self.client.post(f"{self.base}/portfolio/refresh-prices")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def market(self, card_id):
        with Session(self.engine) as session:
            return session.scalar(select(CardPriceRecord.market).where(
                CardPriceRecord.card_id == card_id, CardPriceRecord.printing == "holofoil"))

    def test_only_owned_cards_due_a_check_are_refreshed(self):
        self.linked("due", "old1-4", checked_hours=25)
        self.linked("fresh", "new2-10", checked_hours=1)
        self.linked("unowned", "new2-2")
        for card_id in ("due", "fresh", "alpha"):  # alpha has no provider link.
            self.trade("BUY", 1, "1.00", card_id)
        self.assertEqual(self.refresh(), {"updated": 1, "failed": 0, "remaining": 0})
        self.assertEqual([p for p in self.tcgdex.paths() if p.startswith("/cards/")],
                         ["/cards/old1-4"])
        self.assertEqual(self.market("due"), Decimal("1019.67"))
        self.assertEqual(self.market("fresh"), Decimal("3.00"))

    def test_failure_keeps_saved_prices(self):
        self.linked("good", "old1-4", checked_hours=30)
        self.linked("gone", "missing-1", checked_hours=26)
        self.trade("BUY", 1, "1.00", "good")
        self.trade("BUY", 1, "1.00", "gone")
        self.assertEqual(self.refresh(), {"updated": 1, "failed": 1, "remaining": 0})
        self.assertEqual(self.market("gone"), Decimal("3.00"))

    def test_failing_cards_go_behind_the_others(self):
        for number in range(20):
            self.linked(f"bad{number:02}", f"missing-{number}", checked_hours=100)
            self.trade("BUY", 1, "1.00", f"bad{number:02}")
        self.linked("good", "old1-4", checked_hours=30)
        self.trade("BUY", 1, "1.00", "good")
        self.assertEqual(self.refresh(), {"updated": 0, "failed": 20, "remaining": 1})
        app.state.card_gateway = ProviderGateway()  # Past the pause after failures.
        self.assertEqual(self.refresh()["updated"], 1)
        self.assertEqual(self.market("good"), Decimal("1019.67"))

    def test_paused_gateway_does_not_mark_cards_as_failed(self):
        self.linked("good", "old1-4", checked_hours=30)
        self.linked("next", "new2-10", checked_hours=26)
        self.trade("BUY", 1, "1.00", "good")
        self.trade("BUY", 1, "1.00", "next")
        app.state.card_gateway._pause(60)
        self.assertEqual(self.refresh(), {"updated": 0, "failed": 0, "remaining": 2})
        self.assertEqual(app.state.card_refresh_failures, {})
        self.assertEqual(self.tcgdex.paths(), [])
        app.state.card_gateway = ProviderGateway()
        self.assertEqual(self.refresh(), {"updated": 2, "failed": 0, "remaining": 0})

    def test_at_most_twenty_cards_oldest_first(self):
        for number in range(22):
            self.linked(f"c{number:02}", f"missing-{number}", checked_hours=100 - number)
            self.trade("BUY", 1, "1.00", f"c{number:02}")
        result = self.refresh()
        # The provider may pause after repeated failures; the counts still cover 20.
        self.assertEqual((result["updated"] + result["failed"], result["remaining"]), (20, 2))
        asked = [p for p in self.tcgdex.paths() if p.startswith("/cards/")]
        self.assertEqual(asked[0], "/cards/missing-0")


if __name__ == "__main__":
    unittest.main()
