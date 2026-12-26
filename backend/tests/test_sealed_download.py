"""Failing groups, refresh-only dates, absurd update times and restarts. No network."""

from datetime import timedelta
import unittest

from sqlalchemy.orm import Session

from app.models import SealedSync
from app.sealed import registry
from app.services import sealed_sync
from tests.sealed_fixtures import price, product
from tests.test_sealed_sync import SyncTestCase


class DownloadTests(SyncTestCase):
    def seven_groups(self, broken):
        base = self.source.groups[0]
        self.source.groups = [dict(base, groupId=n, name=f"Set {n}") for n in range(1, 8)]
        self.source.products = {n: [product(n * 10, n, f"Set {n} Booster Box")]
                                for n in range(1, 8)}
        self.source.prices = {n: [price(n * 10, 5)] for n in range(1, 8)}
        self.source.fail = {f"{n}/products": 404 for n in broken}

    def group(self, group_id):
        with Session(self.engine) as session:
            return session.get(SealedSync, (registry.provider_key(), str(group_id)))

    def complete(self):
        return self.get("/sealed")["first_download_complete"]

    def hours(self, job, count):
        for _ in range(count):
            job.run_round()
            self.now_at += timedelta(hours=1)

    def test_groups_that_always_fail_do_not_block_the_others(self):
        self.seven_groups(broken=(7, 6, 5))  # The three newest.
        job = self.job()
        job.run_round()
        self.assertEqual((len(self.named()), self.complete()), (0, False))
        self.now_at += timedelta(hours=1)
        job.run_round()
        self.assertEqual((len(self.named()), self.complete()), (4, True))

    def test_retries_back_off_and_stay_under_the_cap(self):
        self.seven_groups(broken=(7, 6, 5))
        self.hours(self.job(), 30)
        tries = self.source.paths().count("7/products")
        self.assertEqual(tries, 5)  # Hours 0, 1, 3, 7 and 15.
        self.assertLessEqual(self.state().request_count, sealed_sync.DAILY_REQUESTS)
        self.assertGreater(self.group(7).request_count, 1)

    def test_a_group_that_recovers_is_saved_and_the_update_is_finished(self):
        self.seven_groups(broken=(7,))
        job = self.job()
        self.hours(job, 2)
        self.assertIsNone(self.state().published)
        self.assertTrue(self.complete())
        self.source.fail = {}
        self.hours(job, 3)
        self.assertEqual(len(self.named()), 7)
        self.assertIsNotNone(self.state().published)
        self.assertEqual((self.group(7).request_count, self.group(7).lease_until), (0, None))

    def test_server_errors_on_the_newest_groups_do_not_block_either(self):
        self.seven_groups(broken=())
        self.source.fail = {f"{n}/products": 500 for n in (7, 6, 5)}
        job = self.job()
        for _ in range(3):
            job.gateway = sealed_sync.sealed_gateway()  # The pause is over by then.
            self.hours(job, 1)
        self.assertEqual(len(self.named()), 4)

    def test_a_date_that_is_only_the_refresh_date_is_not_newest(self):
        self.source.groups[0].update(name="POP Series 1", publishedOn="2026-06-30T00:00:00")
        self.job().run_round()
        self.assertEqual(self.source.paths()[2], "2/products")
        self.assertIsNone(self.named()["Old Set Booster Box"].released_on)
        self.assertEqual(self.get("/sealed")["products"][-1]["name"], "Old Set Booster Box")

    def test_a_real_date_survives_its_release_day(self):
        self.source.groups[1]["publishedOn"] = "2026-07-02T00:00:00"
        job = self.job()
        job.run_round()
        self.next_update(2)  # The update published on the release day.
        job.run_round()
        self.assertEqual(str(self.named()["New Set Booster Pack"].released_on), "2026-07-02")

    def test_an_absurd_update_time_neither_stops_updates_nor_raises(self):
        job = self.job()
        for stamp in ("9999-12-31T23:59:59+0000", "2099-01-01T00:00:00+0000",
                      "0001-01-01T00:00:00+0000"):
            self.source.stamp = stamp
            self.source.calls.clear()
            job.run_round()
            job.run_round()  # Once a day, not once an hour.
            self.assertEqual(self.source.paths().count("last-updated.txt"), 1, stamp)
            self.assertTrue(self.state().published.startswith(str(self.now_at.date())))
            self.now_at += timedelta(days=1, hours=1)

    def test_a_saved_far_future_time_is_ignored(self):
        job = self.job()
        job.run_round()
        for saved in ("9999-12-31T23:59:59+00:00", "2099-01-01T00:00:00+00:00"):
            job._mark(registry.provider_key(), published=saved)
            self.next_update()
            self.source.calls.clear()
            job.run_round()
            self.assertIn("2/prices", self.source.paths(), saved)

    def test_a_restart_after_a_kill_resumes_within_minutes(self):
        killed = self.job()
        self.assertTrue(killed._take_lease(registry.provider_key()))  # Never released.
        restarted = self.job()
        waits = []

        def wait(seconds):
            if seconds > sealed_sync.PAUSE_SECONDS:
                waits.append(seconds)
                self.now_at += timedelta(seconds=seconds)
            return len(waits) > 2

        restarted.wait = wait
        restarted.run()
        self.assertEqual(waits[0], sealed_sync.START_SECONDS)
        self.assertLessEqual(sum(waits[:2]), 7 * 60)
        self.assertTrue(self.named())


if __name__ == "__main__":
    unittest.main()
