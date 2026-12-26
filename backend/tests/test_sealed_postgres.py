"""Simultaneous sealed writes and the update's counters in a disposable PostgreSQL schema."""

from datetime import datetime, timezone
import unittest

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import SealedProduct, SealedSync, Transaction
from app.schemas.transaction import PortfolioTransactionCreate
from app.services.sealed import search_sealed, sealed_filters
from app.services.sealed_sync import SealedPriceSync
from app.services.transactions import create_portfolio_transaction
from tests import test_portfolio_postgres

NOW = datetime(2026, 7, 1, tzinfo=timezone.utc)


class PostgreSQLSealedTests(test_portfolio_postgres.PostgreSQLDeleteRaceTests):
    """The guarded disposable schema and lock race of the portfolio tests."""

    test_delete_and_sale_cannot_both_use_one_copy = None

    def setUp(self):
        super().setUp()
        with Session(self.engine) as session, session.begin():
            session.add(SealedProduct(id="box", name="Pokémon Box 100%", type="Tin",
                                      set_name="S", last_seen_at=NOW))

    def write(self, session, kind):
        create_portfolio_transaction(session, self.user_id, PortfolioTransactionCreate(
            sealed_product_id="box", type=kind, quantity=1,
            price_per_unit=None if kind == "OPEN" else "1.00"))

    def test_opening_and_selling_cannot_both_use_one_product(self):
        for first, second in (("OPEN", "SELL"), ("SELL", "OPEN")):
            with self.subTest(first=first):
                with Session(self.engine) as session:
                    session.query(Transaction).delete()
                    session.commit()
                    self.write(session, "BUY")
                self.assertEqual(
                    self.race(lambda s: self.write(s, first), lambda s: self.write(s, second)),
                    ("saved", "refused"))

    def test_tables_built_from_the_models_enforce_the_product_key(self):
        with Session(self.engine) as session:
            session.add(Transaction(user_id=self.user_id, sealed_product_id="missing",
                                    type="BUY", quantity=1, price_per_unit=1))
            with self.assertRaisesRegex(IntegrityError, "fk_transactions_sealed_product"):
                session.commit()

    def test_search_and_the_request_cap_on_postgresql(self):
        with Session(self.engine) as session:
            self.assertEqual(search_sealed(
                session, q="pokemon box 100%", set_id="name:S", type="Tin", page=1)["total"], 1)
            self.assertEqual(sealed_filters(session)["sets"], [{"id": "name:S", "name": "S"}])
        job = SealedPriceSync(lambda: Session(self.engine), None, clock=lambda: NOW,
                              wait=lambda seconds: False)
        self.assertTrue(job._take_lease("source"))
        job._asked = False
        for _ in range(2):
            job._request("source", lambda deadline: None)
        with Session(self.engine) as session:
            self.assertEqual(session.get(SealedSync, ("source", "")).request_count, 2)


if __name__ == "__main__":
    unittest.main()
