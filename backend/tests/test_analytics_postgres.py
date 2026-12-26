"""PostgreSQL: two saves of one card take turns. Never use the development database."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.types import CardDetail, CardPrice, CardSummary
from app.db.base import Base
from app.models import Card, CardPriceHistory, CardPriceRecord

SAVES = 20


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLSimultaneousSaveTests(unittest.TestCase):
    def setUp(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "saverace_" + uuid4().hex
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
        with Session(self.engine) as session:
            session.add(Card(id="race", name="Race", set_name="Test", card_number="1"))
            session.commit()

    def test_simultaneous_saves_of_one_card_do_not_deadlock(self):
        detail = CardDetail(CardSummary("race", "Race", "1", "x", "Test"), prices=(
            CardPrice("test", "USD", "holofoil", market=Decimal("1.00")),
            CardPrice("test", "USD", "normal", market=Decimal("2.00"))))
        start = Barrier(2)
        began = datetime.now(timezone.utc)

        def save(worker):
            failures = []
            start.wait(timeout=30)  # Only once: pacing each save would hide the deadlock.
            for number in range(SAVES):
                with Session(self.engine, autoflush=False) as session:
                    try:
                        storage.save_detail(session, "tcgdex", "race", detail, None,
                                            began + timedelta(seconds=number * 2 + worker))
                    except Exception as error:  # Count every failed save.
                        failures.append(type(error).__name__)
            return failures

        with ThreadPoolExecutor(2) as pool:
            failures = [name for found in pool.map(save, range(2)) for name in found]
        self.assertEqual(failures, [])
        with Session(self.engine) as session:
            count = lambda model: session.scalar(select(func.count()).select_from(model))
            self.assertEqual(count(CardPriceRecord), 2)
            self.assertEqual(count(CardPriceHistory), 2 * 2 * SAVES)


if __name__ == "__main__":
    unittest.main()
