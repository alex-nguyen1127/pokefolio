"""The TCGCSV adapter, type rules and the daily sealed update. No network, no sleeping."""

from datetime import timedelta
from decimal import Decimal
import json
import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.main import app
from app.models import (
    CardSet, SealedExternalId, SealedPriceHistory, SealedPriceRecord, SealedProduct, SealedSync,
)
from app.sealed import registry
from app.sealed.provider import SealedProvider
from app.sealed.types import (
    ProductList, SealedGroup, SealedPrice, SealedProductInfo, is_accessory, product_type,
)
from app.services import sealed_sync
from app.services.sealed_sync import sealed_gateway
from tests.sealed_fixtures import SealedTestCase, price, product


class RuleTests(unittest.TestCase):
    def test_types_come_from_names(self):
        for name, expected in (
                ("Set Booster Pack", "Booster Pack"),
                ("Set Booster Pack Art Bundle [Set of 4]", "Bundle"),
                ("Set Booster Bundle Display", "Bundle"),
                ("Set Booster Box [Revised]", "Booster Box"),
                ("Set Pokemon Center Elite Trainer Box (Exclusive)", "Elite Trainer Box"),
                ("Set Mini Tin [Mew]", "Tin"), ("Mini Tin Display", "Tin"),
                ("Set Single Pack Blister [Eevee]", "Blister"),
                ("Knock Out Collection [Kyogre]", "Collection"), ("Mew V Box", "Collection"),
                ("Deck Crafter's Collection - Meowth ex", "Collection"),
                ("League Battle Deck [Zacian V]", "Deck"),
                ("League Battle Deck Case [Mega Lucario ex]", "Case"),
                ("Set Elite Trainer Box Case (Dollar General Exclusive)", "Case"),
                ("Pokemon TCG: Back to School Pencil Case 2023", "Other"),
                ("Holiday Calendar", "Other"), ("Set Build & Battle Box", "Other")):
            self.assertEqual(product_type(name), expected, name)

    def test_only_accessories_are_left_out(self):
        for name in ("Card Sleeves [Pikachu]", "Set Playmat", "Deck Box", "Trainer Binder",
                     "Damage Counter Dice", "Eevee Portfolio"):
            self.assertTrue(is_accessory(name), name)
        for name in ("Set Binder Collection", "Set Sleeved Booster Pack", "Double Album Box",
                     "Twin Mini Portfolio & Booster Packs", "Pikachu Coin Blister"):
            self.assertFalse(is_accessory(name), name)


class SyncTestCase(SealedTestCase):
    def rows(self, model):
        with Session(self.engine, expire_on_commit=False) as session:
            return session.scalars(select(model)).all()

    def named(self):
        return {row.name: row for row in self.rows(SealedProduct)}

    def markets(self):
        names = {row.id: row.name for row in self.rows(SealedProduct)}
        return {names[row.sealed_product_id]: None if row.market is None else str(row.market)
                for row in self.rows(SealedPriceRecord)}

    def state(self):
        with Session(self.engine) as session:
            return session.get(SealedSync, (registry.provider_key(), ""))


class SyncTests(SyncTestCase):
    def test_the_first_download_saves_sealed_products_only(self):
        with Session(self.engine) as session:
            session.add(CardSet(id="old", name="Old Set"))
            session.commit()
        self.job().run_round()
        self.assertEqual(self.source.paths(), [
            "last-updated.txt", "groups", "2/products", "2/prices", "1/products", "1/prices"])
        self.assertEqual(self.waits, [0.25] * 5)
        named = self.named()
        self.assertEqual(set(named), {
            "Old Set Booster Box", "New Set Elite Trainer Box", "New Set Booster Pack"})
        box = named["Old Set Booster Box"]
        self.assertEqual((box.type, box.set_id, box.set_name), ("Booster Box", "old", "Old Set"))
        self.assertEqual(named["New Set Booster Pack"].set_name, "New Set")
        self.assertIsNone(named["New Set Booster Pack"].set_id)
        self.assertEqual(self.markets(), {
            "Old Set Booster Box": "100.50", "New Set Elite Trainer Box": "40.00",
            "New Set Booster Pack": None})
        self.assertEqual(self.rows(SealedPriceHistory), [])  # Nobody has traded any.
        self.assertTrue(self.get("/sealed")["first_download_complete"])

    def test_one_published_update_is_read_once(self):
        job = self.job()
        job.run_round()
        self.source.calls.clear()
        self.now_at += timedelta(minutes=1)
        self.source.stamp = "2026-06-30T20:05:00+0000"
        job.run_round()
        self.assertEqual(self.source.paths(), [])  # Less than a day after that update.
        self.now_at += timedelta(days=2)
        job.run_round()
        self.assertEqual(self.source.paths(), ["last-updated.txt"])
        self.next_update()
        self.source.calls.clear()
        self.source.groups[0]["modifiedOn"] = "m2"
        job.run_round()
        self.assertEqual(self.source.paths(), [
            "last-updated.txt", "groups", "2/prices", "1/products", "1/prices"])

    def test_history_is_added_for_traded_products_and_missing_prices_are_null(self):
        job = self.job()
        job.run_round()
        box = self.named()["Old Set Booster Box"].id
        self.deal("BUY", 1, "90.00", box)
        self.next_update()
        self.source.prices[1] = [price(12, 3)]  # The box has no price now.
        job.run_round()
        self.assertEqual(self.markets()["Old Set Booster Box"], None)
        self.next_update()
        self.source.prices[1] = [price(11, 120)]
        self.source.groups[0]["modifiedOn"] = "m2"
        self.source.products[1] = [product(12, 1, "Testcard", "Number")]  # Delisted.
        job.run_round()
        self.assertIn("Old Set Booster Box", self.named())  # Kept, without a price.
        self.assertEqual(self.markets()["Old Set Booster Box"], None)
        self.assertEqual(
            [None if r.market is None else str(r.market)
             for r in sorted(self.rows(SealedPriceHistory), key=lambda r: r.id)],
            ["100.50", None, None])

    def test_empty_or_malformed_answers_keep_saved_prices(self):
        job = self.job()
        job.run_round()
        saved = self.markets()
        bad = (b"", b"<html>", b'{"success": false, "results": []}',
               b'{"success": true, "results": []}',
               b'{"success": true, "results": [{"productId": 11}]}', 500, 404,
               httpx.ConnectError("down"))
        for number, failure in enumerate(bad):
            self.next_update()
            self.source.fail = {"1/prices": failure, "2/prices": failure}
            job.gateway = sealed_gateway()
            job.run_round()
            self.assertEqual(self.markets(), saved, number)
        self.source.fail = {"1/products": b'{"success": true, "results": []}'}
        self.next_update()
        self.source.groups[0]["modifiedOn"] = "m2"
        job.run_round()
        self.assertEqual(self.markets(), saved)

    def test_a_failed_group_is_the_only_one_tried_again(self):
        self.source.fail = {"1/prices": 500}
        job = self.job()
        job.run_round()
        self.assertEqual(set(self.named()), {"New Set Elite Trainer Box", "New Set Booster Pack"})
        self.assertIsNone(self.state().published)
        self.source.fail = {}
        self.source.calls.clear()
        job.run_round()
        self.assertEqual(self.source.paths(), [
            "last-updated.txt", "groups", "1/products", "1/prices"])
        self.assertIsNotNone(self.state().published)

    def test_three_failures_in_a_row_end_the_round(self):
        self.source.groups = [dict(self.source.groups[0], groupId=n) for n in range(1, 8)]
        self.source.products, self.source.prices = {}, {}
        self.source.fail = {"/products": 404}
        self.job().run_round()
        self.assertEqual(len(self.source.calls), 5)

    def test_the_daily_cap_survives_a_restart(self):
        with patch.object(sealed_sync, "DAILY_REQUESTS", 4):
            self.job().run_round()
            self.assertEqual(len(self.source.calls), 4)
            self.job().run_round()  # A new process on the same day.
            self.assertEqual((len(self.source.calls), self.state().request_count), (4, 4))
            self.now_at += timedelta(days=1)
            self.source.calls.clear()
            self.job().run_round()
        # The group already saved is skipped, so the next day finishes the rest.
        self.assertEqual(self.source.paths(), [
            "last-updated.txt", "groups", "1/products", "1/prices"])
        self.assertEqual(len(self.named()), 3)

    def test_stopping_ends_the_round_and_another_process_waits_for_the_lease(self):
        stopped = self.job()
        stopped.wait = lambda seconds: True
        stopped.run_round()
        self.assertEqual(len(self.source.calls), 1)
        first, second = self.job(), self.job()
        self.assertTrue(first._take_lease("tcgcsv"))
        self.source.calls.clear()
        second.run_round()
        self.assertEqual(self.source.calls, [])
        self.now_at += sealed_sync.LEASE
        second.run_round()
        self.assertTrue(self.source.calls)

    def test_its_limits_are_separate_from_the_card_gateway(self):
        self.source.fail = {"last-updated.txt": 429}
        job = self.job(app.state.sealed_gateway.__class__(calls_per_minute=300))
        job.run_round()  # Asked to slow down: nothing is raised or lost.
        self.assertTrue(job.gateway.paused())
        self.assertFalse(app.state.card_gateway.paused())
        self.assertIsNot(app.state.sealed_gateway, app.state.card_gateway)
        self.assertEqual(app.state.sealed_gateway.max_response_bytes, 10 * 1024 * 1024)

    def test_the_client_name_is_generic(self):
        seen = []
        original = self.source.handler

        def handler(request):
            seen.append(request.headers["user-agent"])
            return original(request)

        self.source.handler = handler
        self.job().run_round()
        self.assertEqual(set(seen), {"card-client"})


class OtherProvider(SealedProvider):
    def __init__(self, gateway):
        pass

    def last_updated(self, deadline):
        from datetime import datetime, timezone
        return datetime(2026, 7, 1, tzinfo=timezone.utc)

    def list_groups(self, deadline):
        return (SealedGroup("G", "Old Set", "Old Set", None, "1"),)

    def list_products(self, group_id, deadline):
        return ProductList(1, (SealedProductInfo("u-1", "Old Set Booster Box"),))

    def list_prices(self, group_id, deadline):
        return {"u-1": SealedPrice("other", "USD", market=Decimal("7.00"))}


class SwapTests(SyncTestCase):
    def test_linking_first_lets_another_source_keep_saved_transactions(self):
        self.job().run_round()
        box = self.named()["Old Set Booster Box"].id
        self.deal("BUY", 1, "90.00", box)
        with Session(self.engine) as session:
            session.add(SealedExternalId(
                provider="other", external_id="u-1", sealed_product_id=box, group_id="G"))
            session.commit()
        self.next_update()
        with patch.dict(registry.PROVIDERS, {"other": OtherProvider}), \
                patch.dict("os.environ", {"SEALED_API_PROVIDER": "other"}):
            self.job().run_round()
            holding = self.get(f"{self.base}/portfolio/sealed/{box}")["holding"]
        self.assertEqual((holding["quantity"], holding["market_price"]), (1, "7.00"))
        self.assertEqual(len(self.rows(SealedProduct)), 3)


class SwitchTests(unittest.TestCase):
    def started(self, value):
        environment = {} if value is None else {"POKEFOLIO_DAILY_PRICES": value}
        with patch.dict("os.environ", environment), \
                patch("app.main.DailyPriceCheck"), patch("app.main.SealedPriceSync") as job:
            if value is None:
                os.environ.pop("POKEFOLIO_DAILY_PRICES", None)
            with TestClient(app) as client:
                self.assertEqual(client.get("/health").status_code, 200)
        return job

    def test_it_is_off_unless_set_to_true(self):
        for value in (None, "", "false", "TRUE"):
            self.started(value).assert_not_called()

    def test_it_starts_and_stops_with_the_app(self):
        job = self.started("true")
        job.return_value.start.assert_called_once_with()
        job.return_value.stop.assert_called_once_with()

    def test_the_thread_stops_at_once_when_asked(self):
        job = sealed_sync.SealedPriceSync(None, sealed_gateway())
        job.start()
        self.assertTrue(job._thread.daemon)
        job.stop()
        self.assertFalse(job._thread.is_alive())


if __name__ == "__main__":
    unittest.main()
