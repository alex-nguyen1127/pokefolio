"""Shared provider request limits, and the fail-closed guarantee for fixtures."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import httpx

from app.cards import gateway as gateway_module
from app.cards.flight import SingleFlight
from app.cards.gateway import ProviderGateway
from app.cards.types import (
    Deadline, ProviderNotFound, ProviderResponseError, ProviderUnavailable,
)
from card_fixtures import block_network

URL = "https://provider.example.test/cards"
BACKEND = Path(__file__).resolve().parents[1]


class GatewayTests(unittest.TestCase):
    def setUp(self):
        block_network(self)
        self.now = 1000.0
        self.calls = 0
        self.response = lambda: httpx.Response(200, content=b'{"price": 1.10}')
        patcher = patch.object(gateway_module, "network_transport",
                               side_effect=lambda: httpx.MockTransport(self.handler))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.gateway = ProviderGateway(clock=lambda: self.now)

    def handler(self, request):
        self.calls += 1
        return self.response()

    def get(self, seconds=5):
        return self.gateway.get_json(URL, Deadline(seconds))

    def assert_paused_for(self, seconds):
        calls = self.calls
        self.now += seconds - 1
        with self.assertRaises(ProviderUnavailable):
            self.get()
        self.assertEqual(self.calls, calls)
        self.now += 1
        self.response = lambda: httpx.Response(200, content=b"[]")
        self.assertEqual(self.get(), [])

    def test_numbers_are_decimals(self):
        self.assertEqual(self.get(), {"price": Decimal("1.10")})

    def test_bad_responses_are_rejected_without_following_redirects(self):
        for response in (
            httpx.Response(302, headers={"Location": "https://elsewhere.example.test"}),
            httpx.Response(400), httpx.Response(200, content=b"{"),
            httpx.Response(200, content=b'{"a": NaN}'),
            httpx.Response(200, content=b"[" * 100_000),
            httpx.Response(200, content=b" " * (gateway_module.MAX_RESPONSE_BYTES + 1)),
        ):
            with self.subTest(status=response.status_code, size=len(response.content)):
                self.response = lambda: response
                calls = self.calls
                with self.assertRaises(ProviderResponseError):
                    self.get()
                self.assertEqual(self.calls, calls + 1)

    def test_not_found(self):
        self.response = lambda: httpx.Response(404)
        with self.assertRaises(ProviderNotFound):
            self.get()

    def test_429_pauses_for_retry_after_or_a_minute(self):
        for headers, seconds in (({"Retry-After": "120"}, 120), ({}, 60),
                                 ({"Retry-After": "soon"}, 60)):
            with self.subTest(headers=headers):
                self.response = lambda: httpx.Response(429, headers=headers)
                with self.assertRaises(ProviderUnavailable):
                    self.get()
                self.assert_paused_for(seconds)

    def test_three_failures_in_a_row_pause_and_success_resets(self):
        def fail(times):
            self.response = lambda: httpx.Response(503)
            for _ in range(times):
                with self.assertRaises(ProviderUnavailable):
                    self.get()

        fail(2)
        self.response = lambda: httpx.Response(200, content=b"[]")
        self.get()
        fail(2)
        self.response = lambda: httpx.Response(200, content=b"[]")
        self.get()
        fail(3)
        self.assertEqual(self.calls, 9)
        self.assert_paused_for(60)

    def test_total_timeout_counts_as_failure_without_retry(self):
        async def slow(request):
            self.calls += 1
            await asyncio.sleep(5)
            return httpx.Response(200)

        self.handler = slow
        for _ in range(3):
            with self.assertRaises(ProviderUnavailable):
                self.get(0.05)
        with self.assertRaises(ProviderUnavailable):
            self.get()
        self.assertEqual(self.calls, 3)

    def test_calls_cut_off_by_a_nearly_spent_budget_do_not_pause(self):
        async def slow(request):
            self.calls += 1
            await asyncio.sleep(0.3)
            return httpx.Response(200, content=b"[]")

        fast, self.handler = self.handler, slow
        for _ in range(4):
            deadline = Deadline(0.4)
            time.sleep(0.3)  # Earlier work used most of the request's time.
            with self.assertRaises(ProviderUnavailable):
                self.gateway.get_json(URL, deadline)
        self.handler = fast
        self.assertEqual(self.get(), {"price": Decimal("1.10")})
        self.assertEqual(self.calls, 5)

    def test_connection_errors_count_even_when_the_budget_is_nearly_spent(self):
        def refuse():
            raise httpx.ConnectError("refused")

        self.response = refuse
        for _ in range(3):
            deadline = Deadline(0.4)
            time.sleep(0.3)
            with self.assertRaises(ProviderUnavailable):
                self.gateway.get_json(URL, deadline)
        with self.assertRaises(ProviderUnavailable):
            self.get()
        self.assertEqual(self.calls, 3)

    def test_per_minute_limit_holds_under_simultaneous_requests(self):
        self.gateway.calls_per_minute = 5

        def attempt(_index):
            try:
                self.get()
                return True
            except ProviderUnavailable:
                return False

        with ThreadPoolExecutor(max_workers=20) as executor:
            results = list(executor.map(attempt, range(20)))
        self.assertEqual((results.count(True), self.calls), (5, 5))
        self.now += 60
        self.assertTrue(attempt(0))

    def test_at_most_four_calls_at_once(self):
        lock, active, peak = threading.Lock(), [0], [0]

        def slow(request):
            with lock:
                active[0] += 1
                peak[0] = max(peak[0], active[0])
            threading.Event().wait(0.1)
            with lock:
                active[0] -= 1
            return httpx.Response(200, content=b"[]")

        self.handler = slow
        with ThreadPoolExecutor(max_workers=12) as executor:
            list(executor.map(lambda _: self.get(), range(12)))
        self.assertEqual(peak[0], 4)

    def test_waiting_for_an_item_is_bounded(self):
        flights, started, release = SingleFlight(), threading.Event(), threading.Event()

        def hold():
            started.set()
            release.wait(5)

        with ThreadPoolExecutor(max_workers=1) as executor:
            leader = executor.submit(flights.run, "key", hold, 1)
            started.wait(5)
            with self.assertRaises(ProviderUnavailable):
                flights.run("key", self.fail, 0.05)
            release.set()
            leader.result(5)
        self.assertEqual(flights._flights, {})


class FixtureIsolationTests(unittest.TestCase):
    def test_live_backend_fixture_cannot_reach_a_provider(self):
        script = (
            "import tests.proxy_backend\n"
            "from app.cards.gateway import ProviderGateway\n"
            "from app.cards.types import Deadline\n"
            "try:\n"
            "    ProviderGateway().get_json('https://provider.example.test', Deadline(5))\n"
            "except RuntimeError as error:\n"
            "    raise SystemExit(0 if 'must not contact' in str(error) else 2)\n"
            "raise SystemExit(1)\n"
        )
        with tempfile.TemporaryDirectory(prefix="pokefolio-proxy-") as directory:
            environment = os.environ | {
                "DATABASE_URL": "", "POKEFOLIO_TEST_DATABASE_URL": "",
                "POKEFOLIO_PROXY_TEST_DATABASE": str(Path(directory) / "proxy.sqlite"),
            }
            result = subprocess.run([sys.executable, "-c", script], cwd=BACKEND,
                                    env=environment, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
