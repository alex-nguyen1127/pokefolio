"""The daily price check: what is due, limits, failures, shutdown and being off."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.cards.flight import SingleFlight
from app.cards.gateway import ProviderGateway
from app.main import app
from app.models import Card, CardExternalId, CardPriceHistory, Transaction
from app.services import daily_prices
from app.services.daily_prices import DailyPriceCheck
from tests.card_fixtures import CardApiTestCase, summary

NOW = datetime(2026, 6, 2, 1, tzinfo=timezone.utc)


class DailyPriceCheckTests(CardApiTestCase):
    def setUp(self):
        super().setUp()
        self.now, self.elapsed, self.waits, self.stop_after = NOW, 0.0, [], None
        self.gateway = ProviderGateway(clock=lambda: self.elapsed)
        self.failures = {}
        self.open_sessions = []

    def wait(self, seconds):
        self.waits.append(seconds)
        self.elapsed += seconds
        self.now += timedelta(seconds=seconds)
        return self.stop_after is not None and len(self.waits) >= self.stop_after

    def open_session(self):
        session = Session(self.engine, autoflush=False)
        self.open_sessions.append(session)
        return session

    def check(self):
        return DailyPriceCheck(self.open_session, self.gateway, SingleFlight(), self.failures,
                               clock=lambda: self.now, wait=self.wait)

    def card(self, card_id, checked=None, owned=1, sold=0, provider="tcgdex"):
        external = f"old1-{card_id}"
        self.tcgdex.cards[external] = self.tcgdex.detail(
            summary(external, card_id, card_id, "old1", "Old Set"))
        with Session(self.engine) as session:
            session.add(Card(id=card_id, name=card_id, set_name="Old Set", card_number="1",
                             checked_at=checked))
            session.flush()
            session.add(CardExternalId(provider=provider, external_id=external, card_id=card_id))
            for kind, quantity in (("BUY", owned), ("SELL", sold)):
                if quantity:
                    session.add(Transaction(user_id=self.user_id, card_id=card_id, type=kind,
                                            quantity=quantity, price_per_unit=Decimal(1)))
            session.commit()

    def fetched(self):
        return [path.removeprefix("/cards/old1-") for path in self.tcgdex.paths()
                if path.startswith("/cards/")]

    def test_due_owned_cards_are_checked_once_a_utc_day_oldest_first(self):
        self.card("recent", NOW - timedelta(hours=2))  # Yesterday in UTC: due.
        self.card("old", NOW - timedelta(days=3))
        self.card("never")
        self.card("today", NOW - timedelta(minutes=30))
        self.card("sold", sold=1)
        self.card("unowned", owned=0)
        self.card("elsewhere", provider="other")
        self.check().run_round()
        self.assertEqual(self.fetched(), ["never", "old", "recent"])
        self.assertEqual(self.count(CardPriceHistory), 6)
        self.check().run_round()
        self.assertEqual(len(self.fetched()), 3)
        self.now += timedelta(days=1)
        self.check().run_round()
        self.assertEqual(len(self.fetched()), 7)

    def test_batches_pause_and_leave_half_of_each_minute_for_people(self):
        for index in range(12):
            self.card(f"c{index:02d}")
        self.check().run_round()
        self.assertEqual((len(self.fetched()), self.waits), (12, [10, 10]))
        self.now += timedelta(days=1)
        self.elapsed += 100
        self.waits.clear()
        handler, in_last_minute = self.tcgdex.handler, []

        def observe(request):
            in_last_minute.append(sum(1 for t in self.gateway._calls if t > self.elapsed - 60))
            return handler(request)

        self.tcgdex.handler = observe
        self.tcgdex.install(self)
        with patch.dict("os.environ", {"CARD_API_CALLS_PER_MINUTE": "6"}):
            self.gateway._admit()  # A call by a person counts towards the share.
            started = self.elapsed
            self.check().run_round()
        self.assertEqual(len(self.fetched()), 24)
        self.assertEqual(max(in_last_minute), 3)  # Half of 6 a minute, never more.
        self.assertGreaterEqual(self.elapsed - started, 180)

    def test_a_paused_provider_ends_the_round(self):
        self.card("one")
        self.card("two")
        self.gateway._pause(60)
        self.check().run_round()
        self.assertEqual((self.fetched(), self.waits, self.failures), ([], [], {}))

    def test_a_slow_down_answer_is_not_a_failure_and_ends_the_round(self):
        self.card("one")
        self.card("two")
        self.tcgdex.fail = 429
        self.check().run_round()
        self.assertEqual((len(self.fetched()), self.failures), (1, {}))

    def test_failures_wait_for_the_next_round_and_go_last(self):
        for card_id in ("bad1", "bad2", "bad3", "good"):
            self.card(card_id)
        for card_id in ("bad1", "bad2", "bad3"):
            del self.tcgdex.cards[f"old1-{card_id}"]
        with self.assertLogs("app.services.daily_prices", "WARNING"):
            self.check().run_round()
        self.assertEqual(self.fetched(), ["bad1", "bad2", "bad3", "good"])
        self.assertEqual(set(self.failures), {("tcgdex", c) for c in ("bad1", "bad2", "bad3")})

    def test_server_errors_pause_and_later_rounds_reach_other_cards(self):
        for card_id in ("a", "b", "c", "d"):
            self.card(card_id)
        self.tcgdex.fail = 500
        with self.assertLogs("app.services.daily_prices", "WARNING"):
            self.check().run_round()
        self.assertEqual(self.fetched(), ["a", "b", "c"])
        self.tcgdex.fail = None
        self.elapsed += 3600
        self.check().run_round()
        self.assertEqual(self.fetched()[3:], ["d", "a", "b", "c"])
        self.assertEqual(self.failures, {})

    def test_no_transaction_is_open_during_a_provider_call(self):
        self.card("one")
        self.card("two")
        handler, seen = self.tcgdex.handler, []

        def observe(request):
            seen.append(any(s.in_transaction() for s in self.open_sessions))
            return handler(request)

        self.tcgdex.handler = observe
        self.tcgdex.install(self)
        self.check().run_round()
        self.assertEqual(seen, [False, False])

    def test_the_loop_survives_errors_and_waits_an_hour_between_rounds(self):
        self.stop_after = 3
        with patch.object(DailyPriceCheck, "run_round", side_effect=RuntimeError("secret")):
            with self.assertLogs("app.services.daily_prices", "WARNING") as logs:
                self.check().run()
        self.assertEqual(self.waits, [10, 3600, 3600])
        self.assertNotIn("secret", "".join(logs.output))

    def test_stopping_ends_a_round_between_cards(self):
        self.card("one")
        check = self.check()
        check.stopping.set()
        check.run_round()
        self.assertEqual(self.fetched(), [])

    def test_the_thread_stops_at_once_when_asked(self):
        check = DailyPriceCheck(self.open_session, self.gateway, SingleFlight(), {})
        check.start()
        self.assertTrue(check._thread.daemon)
        check.stop()
        self.assertFalse(check._thread.is_alive())


class DailyPriceSwitchTests(unittest.TestCase):
    def started(self, value):
        environment = {} if value is None else {"POKEFOLIO_DAILY_PRICES": value}
        with patch.dict("os.environ", environment), patch("app.main.DailyPriceCheck") as check:
            if value is None:
                import os
                os.environ.pop("POKEFOLIO_DAILY_PRICES", None)
            with TestClient(app) as client:
                self.assertEqual(client.get("/health").status_code, 200)
        return check

    def test_it_is_off_unless_set_to_true(self):
        for value in (None, "", "false", "1", "TRUE"):
            self.started(value).assert_not_called()

    def test_it_starts_and_stops_with_the_app(self):
        check = self.started("true")
        check.return_value.start.assert_called_once_with()
        check.return_value.stop.assert_called_once_with()

    def test_the_app_runner_switches_it_on(self):
        from importlib.util import module_from_spec, spec_from_file_location
        from pathlib import Path
        import sys
        path = Path(__file__).resolve().parents[2] / "scripts/app_runner.py"
        spec = spec_from_file_location("app_runner_for_daily", path)
        runner = module_from_spec(spec)
        sys.modules[spec.name] = runner  # Dataclasses look their module up.
        self.addCleanup(sys.modules.pop, spec.name)
        with patch.object(sys, "dont_write_bytecode", True):  # Leave scripts/ clean.
            spec.loader.exec_module(runner)
        services = runner.default_config().services
        self.assertEqual(services["backend"]["env"]["POKEFOLIO_DAILY_PRICES"], "true")
        self.assertNotIn("POKEFOLIO_DAILY_PRICES", services["frontend"]["env"])


if __name__ == "__main__":
    unittest.main()
