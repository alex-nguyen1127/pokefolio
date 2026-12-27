"""Buying, selling and opening sealed products, pulls and the combined portfolio."""

from datetime import date, timedelta
from decimal import Decimal, localcontext, Context, ROUND_HALF_UP
import random
import unittest
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.models import SealedPriceHistory, Transaction, User
from app.services.analytics import get_breakdown, get_performance
from app.services.portfolio import get_portfolio, holding_key, load_positions
from app.services.transactions import search_history
from tests.sealed_fixtures import SealedTestCase, at

DAY = date(2026, 6, 1)
PERFORMANCE = "/analytics/performance?range=all&tz=UTC"


class SealedPortfolioTests(SealedTestCase):
    def test_the_worked_example(self):
        self.alpha("30.00")
        self.sealed("box")
        self.deal("BUY", 1, "50.00")
        opening = self.deal("OPEN", 1)["id"]
        self.pull(opening)
        totals = self.portfolio()["totals"]
        self.assertEqual(
            (totals["value"], totals["priced_cost"], totals["unrealized_profit"],
             totals["realized_profit"]), ("30.00", "0.00", "30.00", "-50.00"))
        breakdown = self.get(f"{self.base}/analytics/breakdown")
        self.assertEqual((breakdown["totals"]["total_profit"], breakdown["opened_cost"],
                          breakdown["sales"]), ("-20.00", "50.00", []))
        detail = self.get(f"{self.base}/portfolio/sealed/box")
        result = detail["openings"][0]
        self.assertEqual((result["cost"], result["pulls_value"], result["result"],
                          result["unpriced_pulls"]), ("50.00", "30.00", "-20.00", 0))
        self.assertEqual((detail["holding"]["quantity"], detail["holding"]["realized_profit"]),
                         (0, "-50.00"))
        self.assertEqual([t["type"] for t in detail["transactions"]], ["OPEN", "BUY"])

    def test_a_result_counts_sold_pulls_and_says_which_have_no_price(self):
        self.alpha("30.00")
        self.card("bare", "Baremon", {})
        self.sealed("box")
        self.deal("BUY", 2, "10.00")
        opening = self.deal("OPEN", 2)["id"]
        self.pull(opening, quantity=2)
        self.trade("SELL", 2, "1.00", "alpha", printing="holofoil", traded_on="2026-06-03")
        self.pull(opening, "bare", printing=None)
        result = self.get(f"{self.base}/portfolio/sealed/box")["openings"][0]
        self.assertEqual((result["pulls_value"], result["result"], result["unpriced_pulls"]),
                         ("60.00", "40.00", 1))

    def test_no_sequence_takes_a_quantity_below_zero(self):
        self.sealed("box")
        buy = self.deal("BUY", 2, "10.00", day=DAY + timedelta(days=5))["id"]
        for kind, price in (("SELL", "1.00"), ("OPEN", None)):
            self.deal(kind, 1, price, expected=409)  # Before it was bought.
            self.deal(kind, 3, price, day=DAY + timedelta(days=6), expected=409)
        opening = self.deal("OPEN", 1, day=DAY + timedelta(days=8))["id"]
        sale = self.deal("SELL", 1, "20.00", day=DAY + timedelta(days=9))["id"]
        self.deal("SELL", 1, "20.00", day=DAY + timedelta(days=7), expected=409)
        path = f"{self.base}/transactions/"
        self.assertEqual(self.client.delete(path + buy).status_code, 409)
        for transaction in (sale, opening, buy):
            self.assertEqual(self.client.delete(path + transaction).status_code, 204)

    def test_pull_rules_and_deleting_an_opening(self):
        self.alpha("30.00")
        self.sealed("box")
        self.deal("BUY", 1, "10.00")
        opening = self.deal("OPEN", 1, day=DAY + timedelta(days=2))["id"]
        self.pull(opening, day=DAY + timedelta(days=1), expected=422)
        self.pull(str(uuid4()), expected=404)
        self.pull(opening, "missing", day=DAY + timedelta(days=3), expected=404)
        self.pull(opening, printing="unknown", day=DAY + timedelta(days=3), expected=422)
        pull = self.pull(opening, day=DAY + timedelta(days=3))
        self.assertEqual((pull["kind"], pull["opened_from"], pull["price_per_unit"]),
                         ("card", opening, "0.00"))
        self.pull(pull["id"], expected=404)  # Not an opening.
        response = self.client.delete(f"{self.base}/transactions/{opening}")
        self.assertEqual((response.status_code, response.json()["detail"]),
                         (409, "Delete the cards pulled from this opening first"))
        for transaction in (pull["id"], opening):
            self.assertEqual(
                self.client.delete(f"{self.base}/transactions/{transaction}").status_code, 204)

    def test_invalid_requests(self):
        self.sealed("box")
        base = {"sealed_product_id": "box", "type": "BUY", "quantity": 1,
                "price_per_unit": "1.00"}
        for change in ({"price_per_unit": None}, {"price_per_unit": "1.001"},
                       {"quantity": 0}, {"quantity": "1"}, {"printing": "normal"},
                       {"card_id": "alpha"}, {"sealed_product_id": None},
                       {"type": "OPEN"}, {"opened_from": str(uuid4())},
                       {"traded_on": "2999-01-01"},
                       {"sealed_product_id": None, "card_id": "alpha"}):
            self.post(base | change, 422)
        self.post(base | {"sealed_product_id": "nothing"}, 404)
        self.assertEqual(self.client.post(
            f"{self.base}/portfolio/transactions", json=base,
            headers={"Origin": "https://evil.example.test"}).status_code, 403)

    def test_card_only_lists_ignore_sealed_transactions(self):
        self.alpha("30.00")
        self.trade("BUY", 1, "1.00", printing="holofoil")
        holdings = self.get(f"{self.base}/holdings")
        plain = self.get(f"{self.base}/transactions")
        self.sealed("box")
        self.deal("BUY", 3, "10.00")
        self.deal("OPEN", 1)
        self.assertEqual(self.get(f"{self.base}/holdings"), holdings)
        self.assertEqual(self.get(f"{self.base}/transactions"), plain)
        self.assertEqual(self.get(f"{self.base}/transactions?offset=1")["transactions"], [])
        self.assertEqual(self.get(f"{self.base}/transactions?offset=1")["total"], 1)
        self.get(f"{self.base}/portfolio/box", 404)

    def test_kind_switches_totals_history_and_analytics(self):
        self.alpha("30.00")
        self.trade("BUY", 1, "1.00", printing="holofoil")
        self.sealed("box", "70.00", name="Alphamon Booster Box")
        self.deal("BUY", 1, "50.00")
        self.sealed("tin", None, name="Quiet Tin", kind="Tin")
        self.deal("BUY", 1, "5.00", "tin")
        for kind, value, cost, owned in (
                (None, "100.00", "51.00", 3), ("card", "30.00", "1.00", 1),
                ("sealed", "70.00", "50.00", 2)):
            query = "" if kind is None else f"?kind={kind}"
            listed = self.get(f"{self.base}/portfolio{query}")
            totals = listed["totals"]
            self.assertEqual((totals["value"], totals["priced_cost"], listed["owned_count"]),
                             (value, cost, owned), kind)
            suffix = "" if kind is None else f"&kind={kind}"
            point = self.get(self.base + PERFORMANCE + suffix)["points"][-1]
            breakdown = self.get(f"{self.base}/analytics/breakdown{query}")
            for name in ("value", "priced_cost", "realized_profit", "unpriced_count"):
                self.assertEqual(point[name], totals[name], name)
                self.assertEqual(breakdown["totals"][name], totals[name], name)
        breakdown = self.get(f"{self.base}/analytics/breakdown")
        self.assertEqual({g["id"]: g["value"] for g in breakdown["by_kind"]},
                         {"card": "30.00", "sealed": "70.00"})
        self.assertEqual([(g["id"], g["kind"]) for g in breakdown["allocation"]["card"]],
                         [("box", "sealed"), ("alpha", "card")])
        rows = self.get(f"{self.base}/portfolio?sort=name&order=asc")["holdings"]
        self.assertEqual(
            [(r["kind"], r["card_id"], r["sealed_product_id"], r["market_price"]) for r in rows],
            [("card", "alpha", None, "30.00"), ("sealed", None, "box", "70.00"),
             ("sealed", None, "tin", None)])
        found = self.get(f"{self.base}/portfolio?q=alphamon&set=name:Sealed%20Set")
        self.assertEqual((found["total"], found["totals"]["value"]), (1, "100.00"))
        history = self.get(f"{self.base}/portfolio/history?q=alphamon")
        self.assertEqual([t["kind"] for t in history["transactions"]], ["card", "sealed"])
        self.assertEqual(self.get(f"{self.base}/portfolio/history?kind=sealed")["total"], 2)
        self.assertEqual(self.get(f"{self.base}/portfolio/history?card_id=alpha")["total"], 1)
        self.deal("OPEN", 1)
        opened = self.get(f"{self.base}/portfolio/history?type=OPEN")
        self.assertEqual(opened["total"], 1)

    def test_sealed_is_included_when_no_kind_is_given(self):
        self.alpha("30.00")
        self.trade("BUY", 2, "1.00", printing="holofoil", traded_on="2026-06-01")
        self.sealed("box", "70.00")
        self.deal("BUY", 2, "50.00")
        self.deal("SELL", 1, "60.00", day=DAY + timedelta(days=1))
        self.check("alpha", at(1), {"holofoil": "30.00"})
        now, zone, user = at(3), ZoneInfo("UTC"), self.user_id

        def listed(**kind):
            with Session(self.engine) as session:
                return get_portfolio(session, user, q=None, set_id=None, sort="value",
                                     order="desc", page=1, **kind)

        with Session(self.engine) as session:
            self.assertEqual({holding_key(*row)[0] for row in load_positions(session, user)[0]},
                             {"card", "sealed"})
            self.assertEqual(search_history(session, user, 10, 0)[1], 3)
            self.assertEqual(get_breakdown(session, user)["owned_count"], 2)
        parts = {kind: listed(kind=kind)["totals"] for kind in ("card", "sealed")}
        for totals in (listed()["totals"], self.portfolio()["totals"]):
            for name, value in totals.items():
                self.assertEqual(Decimal(value), sum(
                    Decimal(part[name]) for part in parts.values()), name)

        def points(**kind):
            with Session(self.engine) as session:
                return get_performance(session, user, "all", zone, now, **kind)["points"]

        def endpoint(query):
            return self.get(self.base + PERFORMANCE + query)["points"]

        for combined, cards, sealed in (
                (points(), points(kind="card"), points(kind="sealed")),
                (endpoint(""), endpoint("&kind=card"), endpoint("&kind=sealed"))):
            last = {"card": cards[-1], "sealed": sealed[-1]}
            self.assertGreater(Decimal(last["sealed"]["value"]), 0)
            by_day = [{p["date"]: p for p in series} for series in (cards, sealed)]
            for point in combined:
                for name in ("total_cost", "priced_cost", "realized_profit", "value",
                             "total_profit", "unpriced_count"):
                    values = [day[point["date"]][name] for day in by_day if point["date"] in day]
                    known = [Decimal(v) for v in values if v is not None]
                    expected = sum(known) if known else None
                    actual = None if point[name] is None else Decimal(point[name])
                    self.assertEqual(actual, expected, (point["date"], name))
        self.assertEqual(self.get(f"{self.base}/portfolio/history")["total"], 3)
        self.assertEqual(self.get(f"{self.base}/analytics/breakdown")["owned_count"], 2)

    def test_a_purchase_starts_the_price_history_once(self):
        self.sealed("box", "70.00", saved=at(2))
        self.deal("BUY", 1, "50.00")
        self.deal("BUY", 1, "50.00")
        with Session(self.engine) as session:
            rows = session.scalars(select(SealedPriceHistory)).all()
            self.assertEqual([(str(r.market), r.saved_at.day) for r in rows], [("70.00", 3)])
        points = self.rows(self.performance(at(4)))
        self.assertEqual(points[date(2026, 6, 5)][3], "140.00")
        result = self.get(self.base + PERFORMANCE)
        values = {p["date"]: p["value"] for p in result["points"]}
        self.assertEqual((values["2026-06-01"], values["2026-06-03"]), (None, "140.00"))
        self.assertEqual(result["first_price_date"], "2026-06-03")

    def test_nobody_reads_or_changes_another_users_sealed_data(self):
        self.alpha("30.00")
        self.sealed("box")
        other = uuid4()
        with Session(self.engine) as session:
            session.add(User(id=other, email="o@example.test", password_hash="unused"))
            session.flush()
            theirs = Transaction(user_id=other, sealed_product_id="box", type="OPEN",
                                 quantity=1, price_per_unit=Decimal(0), traded_on=DAY)
            session.add(theirs)
            session.commit()
            theirs = str(theirs.id)
        self.get(f"/users/{other}/portfolio/sealed/box", 403)
        self.get(f"{self.base}/portfolio/sealed/box", 404)
        self.pull(theirs, expected=404)
        self.assertEqual(self.client.delete(f"{self.base}/transactions/{theirs}").status_code, 404)
        self.assertEqual(self.client.post(
            f"/users/{other}/portfolio/transactions",
            json={"sealed_product_id": "box", "type": "OPEN", "quantity": 1}).status_code, 403)
        anonymous = self.make_client(authenticated=False)
        for path in ("/sealed", "/sealed/filters", "/sealed/box",
                     f"{self.base}/portfolio/sealed/box"):
            self.assertEqual(anonymous.get(path).status_code, 401, path)

    def test_search_filters_order_and_literal_text(self):
        self.sealed("a", name="100% Pokémon Box", released=date(2025, 1, 1), set_name="Old")
        self.sealed("b", name="Zed Tin", kind="Tin", set_name="New")
        self.sealed("c", None, name="Aaa_Pack", kind="Booster Pack", set_name="New")
        self.sealed("d", name="Misc", released=None, set_name="Misc", set_id="s9")

        def ids(query=""):
            return [p["id"] for p in self.get("/sealed" + query)["products"]]

        self.assertEqual(ids(), ["c", "b", "a", "d"])
        self.assertEqual(ids("?q=100%25"), ["a"])
        self.assertEqual(ids("?q=_"), ["c"])
        self.assertEqual(ids("?q=pokemon"), ["a"])
        self.assertEqual(ids("?set=name:New&type=Tin"), ["b"])
        self.assertEqual(ids("?set=s9"), ["d"])
        self.get("/sealed?type=Sleeves", 422)
        result = self.get("/sealed")
        self.assertEqual((result["total"], result["page_size"], result["first_download_complete"],
                          result["products"][0]["market_price"]), (4, 24, False, None))
        filters = self.get("/sealed/filters")
        self.assertEqual([s["id"] for s in filters["sets"]], ["name:New", "name:Old", "s9"])
        self.assertIn("Elite Trainer Box", filters["types"])
        detail = self.get("/sealed/b")
        self.assertEqual((detail["market_price"], detail["source"], detail["currency"]),
                         ("50.00", "test", "USD"))
        self.get("/sealed/nothing", 404)
        self.assertEqual(self.source.calls, [])

    def test_lists_use_a_fixed_number_of_queries(self):
        statements = []
        event.listen(self.engine, "before_cursor_execute",
                     lambda *args: statements.append(args[2]))

        def count(path):
            statements.clear()
            self.get(path)
            return len(statements)

        def add(number):
            product_id = f"p{number}"
            self.sealed(product_id)
            self.deal("BUY", 2, "1.00", product_id)
            opening = self.deal("OPEN", 1, product_id=product_id)["id"]
            self.card(f"c{number}", "Mon", {"holofoil": "1.00"})
            self.pull(opening, f"c{number}")

        paths = ("/sealed", "/sealed/filters", f"{self.base}/portfolio",
                 f"{self.base}/portfolio/history", f"{self.base}{PERFORMANCE}",
                 f"{self.base}/analytics/breakdown", f"{self.base}/portfolio/sealed/p0")
        add(0)
        before = [count(path) for path in paths]
        for number in range(1, 6):
            add(number)
        self.assertEqual([count(path) for path in paths], before)


class ReferenceComparisonTests(SealedTestCase):
    """Random mixed histories against a separate, plain average-cost calculation."""

    def test_random_histories_match_a_reference(self):
        cent = Decimal("0.01")
        self.alpha("3.33")
        self.sealed("box", "17.77")
        self.sealed("tin", None)
        market = {"alpha": Decimal("3.33"), "box": Decimal("17.77"), "tin": None}
        chooser = random.Random(8)
        held = {name: [0, Decimal(0), Decimal(0)] for name in market}  # quantity, cost, realized
        opened = Decimal(0)
        openings = []
        with localcontext(Context(prec=60)):
            for step in range(120):
                name = chooser.choice(list(market))
                quantity, cost, realized = held[name]
                kinds = ["BUY"] if not quantity else (
                    ["BUY", "SELL"] if name == "alpha" else ["BUY", "SELL", "OPEN"])
                kind = chooser.choice(kinds)
                amount = chooser.randint(1, 3 if kind == "BUY" else quantity)
                each = Decimal(chooser.randint(0, 2000)) / 100
                day = DAY + timedelta(days=step // 10)
                if name == "alpha":
                    pulled = bool(openings) and kind == "BUY" and chooser.random() < 0.5
                    if pulled:
                        self.pull(chooser.choice(openings), quantity=amount, price=str(each),
                                  day=day)
                    else:
                        self.trade(kind, amount, str(each), traded_on=str(day), printing="holofoil")
                else:
                    saved = self.deal(kind, amount, None if kind == "OPEN" else str(each),
                                      name, day)
                    if kind == "OPEN":
                        openings.append(saved["id"])
                if kind == "BUY":
                    held[name] = [quantity + amount, cost + amount * each, realized]
                else:
                    removed = cost * amount / quantity
                    proceeds = amount * each if kind == "SELL" else 0
                    opened += removed if kind == "OPEN" else 0
                    held[name] = [quantity - amount,
                                  cost - removed if quantity - amount else Decimal(0),
                                  realized + proceeds - removed]

        def money(value):
            return value.quantize(Decimal("1e-20")).quantize(cent, ROUND_HALF_UP) + 0

        for kind, names in (("card", ["alpha"]), ("sealed", ["box", "tin"]),
                            ("all", list(market))):
            query = "" if kind == "all" else f"?kind={kind}"
            totals = self.get(f"{self.base}/portfolio{query}")["totals"]
            priced = [n for n in names if held[n][0] and market[n] is not None]
            unpriced = [n for n in names if held[n][0] and market[n] is None]
            expected = {
                "value": sum((money(held[n][0] * market[n]) for n in priced), Decimal(0)),
                "priced_cost": sum((money(held[n][1]) for n in priced), Decimal(0)),
                "unpriced_cost": sum((money(held[n][1]) for n in unpriced), Decimal(0)),
                "realized_profit": sum((money(held[n][2]) for n in names), Decimal(0)),
            }
            if unpriced and not priced:
                expected["value"] = None
            for field, value in expected.items():
                actual = totals[field]
                self.assertEqual(None if actual is None else Decimal(actual), value,
                                 (kind, field))
        breakdown = self.get(f"{self.base}/analytics/breakdown")
        self.assertAlmostEqual(Decimal(breakdown["opened_cost"]), money(opened), delta=cent)
        self.assertGreater(opened, 0)


if __name__ == "__main__":
    unittest.main()
