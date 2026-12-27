"""More simultaneous sealed writes: openings, their pulls and deletes, on PostgreSQL."""

from datetime import datetime, timezone
import unittest
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import SealedProduct, Transaction
from app.schemas.transaction import PortfolioTransactionCreate
from app.services.transactions import (
    InsufficientHoldingsError, LinkedPullsError, OpeningNotFoundError,
    create_portfolio_transaction, delete_transaction,
)
from tests import test_portfolio_postgres

REFUSALS = (LinkedPullsError, OpeningNotFoundError)


class PostgreSQLSealedRaceTests(test_portfolio_postgres.PostgreSQLDeleteRaceTests):
    test_delete_and_sale_cannot_both_use_one_copy = None

    def setUp(self):
        super().setUp()
        with Session(self.engine) as session, session.begin():
            session.add(SealedProduct(id="box", name="Box", type="Tin", set_name="S",
                                      last_seen_at=datetime.now(timezone.utc)))

    def write(self, session, **fields):
        return create_portfolio_transaction(session, self.user_id, PortfolioTransactionCreate(
            quantity=1, **fields))["id"]

    def sealed(self, session, kind):
        return self.write(session, sealed_product_id="box", type=kind,
                          price_per_unit=None if kind == "OPEN" else "1.00")

    def fresh(self, *kinds):
        with Session(self.engine) as session:
            session.query(Transaction).filter(Transaction.opened_from.is_not(None)).delete()
            session.query(Transaction).delete()
            session.commit()
        ids = []
        for kind in kinds:
            with Session(self.engine) as session:
                ids.append(self.sealed(session, kind))
        return ids

    def guarded(self, action):
        """The race helper knows the holdings refusal; report the others the same way."""
        def run(session):
            try:
                action(session)
            except REFUSALS:
                raise InsufficientHoldingsError from None
        return run

    def outcome(self, first, second):
        return self.race(self.guarded(first), self.guarded(second))

    def kinds(self):
        with Session(self.engine) as session:
            return sorted(session.scalars(select(Transaction.type)))

    def test_two_openings_cannot_both_use_one_product(self):
        self.fresh("BUY")
        self.assertEqual(self.outcome(lambda s: self.sealed(s, "OPEN"),
                                      lambda s: self.sealed(s, "OPEN")), ("saved", "refused"))
        self.assertEqual(self.kinds(), ["BUY", "OPEN"])

    def test_deleting_an_opening_and_adding_a_pull_cannot_both_happen(self):
        for delete_first, left in ((True, ["BUY"]), (False, ["BUY", "BUY", "OPEN"])):
            with self.subTest(delete_first=delete_first):
                _, opening = self.fresh("BUY", "OPEN")
                delete = lambda s: delete_transaction(s, self.user_id, opening)
                pull = lambda s: self.write(s, card_id="race", type="BUY", price_per_unit="0",
                                            opened_from=opening)
                actions = (delete, pull) if delete_first else (pull, delete)
                self.assertEqual(self.outcome(*actions), ("saved", "refused"))
                self.assertEqual(self.kinds(), left)

    def test_deleting_a_purchase_and_opening_cannot_both_happen(self):
        for delete_first, left in ((True, []), (False, ["BUY", "OPEN"])):
            with self.subTest(delete_first=delete_first):
                buy, = self.fresh("BUY")
                delete = lambda s: delete_transaction(s, self.user_id, buy)
                opening = lambda s: self.sealed(s, "OPEN")
                actions = (delete, opening) if delete_first else (opening, delete)
                self.assertEqual(self.outcome(*actions), ("saved", "refused"))
                self.assertEqual(self.kinds(), left)


if __name__ == "__main__":
    unittest.main()
