"""Opt-in PostgreSQL concurrent card save. Never use the development database."""

from concurrent.futures import ThreadPoolExecutor
import os
from threading import Barrier
import unittest
from uuid import uuid4

from sqlalchemy import create_engine, event, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.types import CardSummary
from app.db.base import Base
from app.models import Card, CardExternalId, CardSet, CardSetExternalId


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLCardSaveTests(unittest.TestCase):
    def test_simultaneous_first_saves_create_one_card_and_set(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "cardsave_" + uuid4().hex
        admin = create_engine(url, hide_parameters=True, connect_args={"connect_timeout": 5})
        self.addCleanup(admin.dispose)
        with admin.begin() as connection:
            self.assertEqual(connection.scalar(text("SELECT current_database()")),
                             "pokefolio_test")
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))

        def remove_test_schema():
            with admin.begin() as connection:
                connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))

        self.addCleanup(remove_test_schema)
        engine = create_engine(
            url, hide_parameters=True,
            connect_args={"connect_timeout": 5, "options":
                          f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=8000"},
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)

        workers = 4
        for model, save in (
            (CardSet, lambda session, set_id: storage.save_sets(
                session, "tcgdex", [("race", "Race set", 1)])["race"]),
            (Card, lambda session, set_id: storage.save_card(
                session, "tcgdex", CardSummary("race-1", "Race", "1", "race", "Race set"),
                set_id)),
        ):
            with self.subTest(model=model.__name__):
                with Session(engine) as session:
                    set_id = session.scalar(select(CardSetExternalId.set_id))
                barrier = Barrier(workers)

                def attempt(_index):
                    with Session(engine, autoflush=False) as session:
                        waited = []

                        # Hold every first attempt after it has found no existing row.
                        def pause_before_insert(*_args):
                            if not waited:
                                waited.append(True)
                                barrier.wait(5)

                        event.listen(session, "before_flush", pause_before_insert)
                        return save(session, set_id)

                with ThreadPoolExecutor(max_workers=workers) as executor:
                    ids = list(executor.map(attempt, range(workers), timeout=30))
                self.assertEqual(len(set(ids)), 1)
                with Session(engine) as session:
                    self.assertEqual(session.scalar(select(func.count()).select_from(model)), 1)
        with Session(engine) as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(CardExternalId)), 1)


if __name__ == "__main__":
    unittest.main()
