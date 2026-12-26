"""A very old trade date cannot make "all" expensive."""

from datetime import date, timedelta
import unittest
from unittest.mock import patch

from app.services import analytics
from tests.analytics_fixtures import AnalyticsTestCase, at, on


class AncientTradeTests(AnalyticsTestCase):
    def test_all_stays_within_a_thousand_points_and_keeps_both_ends(self):
        self.add("BUY", 1, "2.00", date.min)
        self.check("alpha", at(0), {"holofoil": "3.00"})
        days = [point["date"] for point in self.performance(at(1))["points"]]
        self.assertLessEqual(len(days), 1000)
        self.assertGreater(len(days), 990)
        self.assertEqual((days[0], days[-1]), (date.min, on(1)))
        # Even steps, apart from the shorter one down to the first day.
        self.assertEqual(len({later - sooner for sooner, later in zip(days[1:], days[2:])}), 1)

    def test_the_step_widens_only_past_a_thousand_weekly_points(self):
        today = on(0)
        for span, count, step in ((999 * 7, 1000, 7), (999 * 7 + 1, 1000, 8)):
            with self.subTest(span=span):
                days = analytics._sample_dates("all", today - timedelta(days=span), today)
                self.assertLessEqual(len(days), count)
                self.assertEqual(days[-1] - days[-2], timedelta(days=step))
                self.assertEqual(days[0], today - timedelta(days=span))

    def test_only_reported_days_are_walked(self):
        self.add("BUY", 1, "2.00", date.min)
        with patch.object(analytics, "_past_points", wraps=analytics._past_points) as walk:
            self.performance(at(0))
        self.assertLessEqual(len(walk.call_args.args[0]), 999)


if __name__ == "__main__":
    unittest.main()
