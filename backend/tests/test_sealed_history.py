"""Analytics says whether there is any history, also when nothing is owned or sold."""

import unittest

from tests.sealed_fixtures import SealedTestCase


class HistoryTests(SealedTestCase):
    def breakdown(self, kind=None):
        return self.get(f"{self.base}/analytics/breakdown" + (f"?kind={kind}" if kind else ""))

    def test_openings_without_sales_are_history(self):
        self.assertFalse(self.breakdown()["has_history"])
        self.sealed("free")
        self.deal("BUY", 1, "0.00", "free")
        self.deal("OPEN", 1, product_id="free")
        # Every number is zero and nothing was sold, yet there is history.
        for kind, expected in ((None, True), ("sealed", True), ("card", False)):
            answer = self.breakdown(kind)
            self.assertEqual((answer["has_history"], answer["owned_count"], answer["sales"]),
                             (expected, 0, []), kind)


if __name__ == "__main__":
    unittest.main()
