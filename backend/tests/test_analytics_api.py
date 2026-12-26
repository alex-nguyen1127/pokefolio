"""Analytics endpoints: agreement with the dashboard, allocation, ranking and access."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import unittest

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import SESSION_COOKIE_NAME
from app.models import Session as AuthSession
from tests.analytics_fixtures import AnalyticsTestCase
from tests.test_portfolio_endpoints import day

PERFORMANCE = "/analytics/performance?range=1m&tz=UTC"


class AnalyticsReadTests(AnalyticsTestCase):
    def analytics(self):
        return self.get(f"{self.base}/analytics/breakdown")

    def now(self):
        return datetime.now(timezone.utc)

    def holding(self, card_id, cost, market, quantity=1, **card):
        self.plain_card(card_id, card.pop("name", card_id), **card)
        self.trade("BUY", quantity, cost, card_id, printing=None)
        with Session(self.engine) as session:
            from app.models import Transaction
            session.scalar(select(Transaction).where(Transaction.card_id == card_id)
                           ).printing = "holofoil"
            session.commit()
        if market is not None:
            self.check(card_id, self.now(), {"holofoil": market})

    def test_totals_and_todays_point_equal_the_dashboard(self):
        for index in range(7):  # Thirds that only agree if rounded per holding.
            card_id = f"t{index}"
            self.holding(card_id, "0.01", "1.01", quantity=1)
            self.trade("BUY", 2, "0.02", card_id, printing="holofoil")
            self.trade("SELL", 1, "0.05", card_id, printing="holofoil")
        self.holding("unpriced", "3.33", None)
        totals = self.portfolio()["totals"]
        breakdown = self.analytics()
        self.assertEqual({k: breakdown["totals"][k] for k in totals}, totals)
        self.assertEqual(breakdown["owned_count"], self.portfolio()["owned_count"])
        point = self.get(self.base + PERFORMANCE)["points"][-1]
        for name in ("value", "priced_cost", "realized_profit", "unpriced_count"):
            self.assertEqual(point[name], totals[name], name)
        self.assertEqual(point["total_cost"], breakdown["totals"]["total_cost"])
        self.assertEqual(Decimal(point["total_cost"]),
                         Decimal(totals["priced_cost"]) + Decimal(totals["unpriced_cost"]))
        self.assertEqual(point["total_profit"], breakdown["totals"]["total_profit"])
        self.assertEqual(Decimal(point["total_profit"]),
                         Decimal(totals["realized_profit"]) + Decimal(totals["unrealized_profit"]))

    def test_allocation_adds_up_with_eight_groups_and_other(self):
        for index in range(11):
            self.holding(f"c{index:02d}", "1.00", "1.00" if index else "3.00",
                         set_id=f"s{index % 3}", set_name=f"Set {index % 3}",
                         rarity=None if index % 2 else "Rare")
        allocation = self.analytics()["allocation"]
        for split, groups in allocation.items():
            self.assertEqual(sum(Decimal(g["percentage"]) for g in groups), Decimal("100.0"), split)
            self.assertEqual(sum(Decimal(g["value"]) for g in groups), Decimal("13.00"), split)
        cards = allocation["card"]
        self.assertEqual((len(cards), cards[0]["id"], cards[0]["value"]), (9, "c00", "3.00"))
        self.assertEqual((cards[-1]["id"], cards[-1]["name"], cards[-1]["value"]),
                         (None, "Other", "3.00"))
        self.assertEqual({g["name"] for g in allocation["rarity"]}, {"Rare", "Unknown"})
        self.assertEqual({g["id"] for g in allocation["set"]}, {"s0", "s1", "s2"})

    def test_three_equal_shares_still_add_to_one_hundred(self):
        for index in range(3):
            self.holding(f"c{index}", "1.00", "1.00")
        self.assertEqual([g["percentage"] for g in self.analytics()["allocation"]["card"]],
                         ["33.4", "33.3", "33.3"])

    def test_best_worst_and_sales(self):
        self.holding("free", "0.00", "4.00")  # No percentage, ranked in dollars only.
        self.holding("small", "1.00", "3.00")  # +2.00, 200.0%
        self.holding("large", "100.00", "150.00")  # +50.00, 50.0%
        self.holding("down", "10.00", "4.00")  # -6.00, -60.0%
        self.holding("bigdown", "100.00", "90.00")  # -10.00, -10.0%
        self.holding("even", "2.00", "2.00")
        self.holding("unpriced", "2.00", None)
        for index in range(6):
            self.holding(f"up{index}", "10.00", f"1{index + 1}.00")
        self.trade("SELL", 1, "130.00", "large", printing="holofoil")
        self.holding("kept", "1.00", "1.00", quantity=2)
        self.trade("SELL", 1, "0.50", "kept", printing="holofoil")
        result = self.analytics()

        def ids(side, by):
            return [item["card_id"] for item in result[side][by]]

        # "large" is sold out, so it is only a sale.
        self.assertEqual(ids("best", "by_percentage"), ["small", "up5", "up4", "up3", "up2"])
        self.assertEqual(ids("best", "by_amount"), ["up5", "up4", "free", "up3", "up2"])
        self.assertEqual(ids("worst", "by_percentage"), ["down", "bigdown"])
        self.assertEqual(ids("worst", "by_amount"), ["bigdown", "down"])
        self.assertEqual(result["best"]["by_percentage"][0]["return_percentage"], "200.0")
        self.assertIsNone(result["best"]["by_amount"][2]["return_percentage"])
        self.assertEqual(result["worst"]["by_percentage"][0]["return_percentage"], "-60.0")
        self.assertEqual(result["totals"]["unpriced_count"], 1)
        self.assertEqual(
            [(s["card_id"], s["quantity_sold"], s["quantity_owned"], s["realized_profit"])
             for s in result["sales"]],
            [("large", 1, 0, "30.00"), ("kept", 1, 1, "-0.50")])

    def test_empty_and_wholly_unpriced_portfolios(self):
        empty = self.analytics()
        self.assertEqual((empty["owned_count"], empty["totals"]["value"], empty["sales"]),
                         (0, "0.00", []))
        self.assertEqual(empty["allocation"], {"set": [], "card": [], "rarity": []})
        self.holding("unpriced", "2.00", None)
        result = self.analytics()
        self.assertEqual((result["totals"]["value"], result["totals"]["total_profit"],
                          result["totals"]["total_cost"]), (None, None, "2.00"))
        self.assertEqual(result["allocation"]["card"], [])
        self.assertIsNone(self.get(self.base + PERFORMANCE)["first_price_date"])

    def test_a_trade_dated_tomorrow_is_in_the_endpoint_totals(self):
        self.trade("BUY", 1, "5.00", traded_on=day(1))
        point = self.get(f"{self.base}/analytics/performance?range=all&tz=Pacific/Pago_Pago"
                         )["points"][-1]
        self.assertEqual(point["total_cost"], "5.00")

    def test_queries_do_not_grow_with_holdings(self):
        from sqlalchemy import event
        statements = []
        event.listen(self.engine, "before_cursor_execute",
                     lambda *args: statements.append(args[2]))

        def count(path):
            statements.clear()
            self.get(self.base + path)
            return len(statements)

        self.holding("one", "1.00", "2.00")
        before = count(PERFORMANCE), count("/analytics/breakdown")
        for index in range(5):
            self.holding(f"more{index}", "1.00", "2.00")
        self.assertEqual((count(PERFORMANCE), count("/analytics/breakdown")), before)


class AnalyticsAccessTests(AnalyticsTestCase):
    paths = (PERFORMANCE, "/analytics/breakdown")

    def test_only_the_owner_can_read_and_nothing_is_cached(self):
        for path in self.paths:
            response = self.client.get(self.base + path)
            self.assertEqual((response.status_code, response.headers["cache-control"]),
                             (200, "no-store"), path)
            self.assertEqual(self.client.get(f"/users/{self.other_id}{path}").status_code, 403)
        # Ownership is checked before the time zone and range.
        bad = f"/users/{self.other_id}/analytics/performance?range=no&tz=no"
        self.assertEqual(self.client.get(bad).json(), {"detail": "Forbidden"})

    def test_signed_out_and_ended_sessions_are_refused(self):
        with Session(self.engine) as session:
            for row in session.scalars(select(AuthSession)):
                row.revoked_at = datetime.now(timezone.utc) - timedelta(seconds=1)
            session.commit()
        signed_out = self.make_client(authenticated=False)
        for client in (self.client, signed_out):
            for path in self.paths:
                response = client.get(self.base + path)
                self.assertEqual(response.status_code, 401, path)
                self.assertEqual(response.headers["cache-control"], "no-store")

    def test_another_users_trades_are_not_included(self):
        self.add("BUY", 1, "9.00", datetime.now(timezone.utc).date(), user=self.other_id)
        result = self.get(f"{self.base}/analytics/breakdown")
        self.assertEqual((result["owned_count"], result["sales"]), (0, []))
        self.assertEqual(self.get(self.base + PERFORMANCE)["points"][-1]["total_cost"], "0.00")

    def test_unknown_ranges_and_time_zones_are_rejected(self):
        url = f"{self.base}/analytics/performance"
        for query in ({"range": "2y", "tz": "UTC"}, {"range": "1m"}, {"tz": "UTC"}):
            self.assertEqual(self.client.get(url, params=query).status_code, 422, query)
        for zone in ("Mars/Olympus", "../../etc/passwd", "/etc/localtime", "America", "",
                     "localtime", "utc/", "UTC\x00", "A" * 65, "A" * 5000):
            response = self.client.get(url, params={"range": "1m", "tz": zone})
            self.assertEqual(response.status_code, 422, zone[:20])
        for zone in ("UTC", "America/Argentina/Buenos_Aires", "Asia/Calcutta", "Etc/GMT+12"):
            self.assertEqual(self.client.get(url, params={"range": "1y", "tz": zone}).status_code,
                             200, zone)


if __name__ == "__main__":
    unittest.main()
