"""PostgreSQL lock test for a delete racing a sale. Never use the development database."""

import os
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Event
from uuid import uuid4

from sqlalchemy import create_engine, event, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models import Card, Transaction, User
from app.schemas.transaction import TransactionCreate
from app.services.transactions import (
    InsufficientHoldingsError, create_transaction, delete_transaction,
)


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLDeleteRaceTests(unittest.TestCase):
    def setUp(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "deleterace_" + uuid4().hex
        self.admin = create_engine(url, hide_parameters=True,
                                   connect_args={"connect_timeout": 5})
        self.addCleanup(self.admin.dispose)
        with self.admin.begin() as connection:
            self.assertEqual(connection.scalar(text("SELECT current_database()")),
                             "pokefolio_test")
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))

        def remove_test_schema():
            with self.admin.begin() as connection:
                connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))

        self.addCleanup(remove_test_schema)
        self.engine = create_engine(
            url, hide_parameters=True,
            connect_args={"connect_timeout": 5, "options":
                          f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=8000"},
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.user_id = uuid4()
        with Session(self.engine) as session:
            session.add_all([
                User(id=self.user_id, email="race@example.test", password_hash="unused"),
                Card(id="race", name="Race", set_name="Test", card_number="1"),
            ])
            session.commit()

    def trade(self, session, kind):
        return create_transaction(session, self.user_id, TransactionCreate(
            card_id="race", type=kind, quantity=1, price_per_unit=Decimal("1.00")))

    def race(self, first, second):
        """Run ``second`` while ``first`` holds the user lock; return both outcomes."""
        locked, release, ready = Event(), Event(), Event()
        pids = {}

        def work(label, action):
            with self.engine.connect() as connection:
                pids[label] = connection.scalar(text("SELECT pg_backend_pid()"))
                connection.commit()
                if label == "first":
                    def pause(conn, cursor, statement, params, context, many):
                        if "FOR UPDATE" in statement.upper():
                            locked.set()
                            if not release.wait(15):
                                raise TimeoutError("Lock was never released")
                    event.listen(connection, "after_cursor_execute", pause)
                else:
                    ready.set()
                with Session(bind=connection, expire_on_commit=False) as session:
                    try:
                        action(session)
                        return "saved"
                    except InsufficientHoldingsError:
                        return "refused"

        with ThreadPoolExecutor(max_workers=2) as executor:
            one = executor.submit(work, "first", first)
            try:
                self.assertTrue(locked.wait(5))
                two = executor.submit(work, "second", second)
                self.assertTrue(ready.wait(5))
                deadline, blocked = time.monotonic() + 5, False
                with self.admin.connect().execution_options(
                        isolation_level="AUTOCOMMIT") as monitor:
                    while not blocked and time.monotonic() < deadline:
                        blocked = pids["first"] in monitor.scalar(
                            text("SELECT pg_blocking_pids(:pid)"), {"pid": pids["second"]})
                        time.sleep(0.02)
                self.assertTrue(blocked, "The second writer never waited for the lock")
            finally:
                release.set()
            return one.result(timeout=15), two.result(timeout=15)

    def test_delete_and_sale_cannot_both_use_one_copy(self):
        for delete_first in (True, False):
            with self.subTest(delete_first=delete_first):
                with Session(self.engine) as session:
                    session.query(Transaction).delete()
                    session.commit()
                with Session(self.engine, expire_on_commit=False) as session:
                    buy = self.trade(session, "BUY")
                delete = lambda s: delete_transaction(s, self.user_id, buy.id)
                sell = lambda s: self.trade(s, "SELL")
                actions = (delete, sell) if delete_first else (sell, delete)
                self.assertEqual(self.race(*actions), ("saved", "refused"))
                with Session(self.engine) as session:
                    self.assertEqual(sorted(session.scalars(select(Transaction.type))),
                                     [] if delete_first else ["BUY", "SELL"])


if __name__ == "__main__":
    unittest.main()
