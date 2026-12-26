"""Cache writes under concurrency and failure. No provider or development database."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import sqlite3
import tempfile
from threading import Barrier
import unittest
from uuid import uuid4

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.cards import storage
from app.db.base import Base
from app.models import CardApiCache
from card_fixtures import CardApiTestCase

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
LATER = NOW + timedelta(hours=25)
DAY = timedelta(hours=24)
CACHE_WRITES = ("INSERT INTO card_api_cache", "UPDATE card_api_cache")


def write(engine, key, content, now):
    with Session(engine, autoflush=False) as session:
        storage.write_cache(session, "tcgdex", key, content, DAY, now)


def read(engine, key):
    with Session(engine) as session:
        return storage.read_cache(session, "tcgdex", key, LATER)


class SQLiteCacheWriteTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="pokefolio-cache-")
        self.addCleanup(directory.cleanup)
        self.engine, self.other = self.make_engines(Path(directory.name) / "cards.sqlite")

    def make_engines(self, path):
        engines = [create_engine(f"sqlite+pysqlite:///{path}") for _ in range(2)]
        for engine in engines:
            self.addCleanup(engine.dispose)
        Base.metadata.create_all(engines[0])
        return engines

    def test_row_removed_by_another_writer_during_a_refresh_is_written_again(self):
        for key in ("search:a", "search:b"):
            write(self.engine, key, "old", NOW)
        interrupted = []

        def refresh_other_key_first(_connection, _cursor, statement, *_args):
            if not interrupted and statement.startswith(CACHE_WRITES):
                interrupted.append(True)
                write(self.other, "search:b", "new b", LATER)  # Removes expired search:a.

        event.listen(self.engine, "before_cursor_execute", refresh_other_key_first)
        write(self.engine, "search:a", "new a", LATER)
        self.assertEqual(interrupted, [True])
        self.assertEqual(read(self.engine, "search:a"), ("new a", True))
        self.assertEqual(read(self.engine, "search:b"), ("new b", True))


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLCacheWriteTests(SQLiteCacheWriteTests):
    """The same checks, and simultaneous writers, on a disposable schema."""

    def make_engines(self, _path):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "cardcache_" + uuid4().hex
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
        engines = [create_engine(
            url, hide_parameters=True,
            connect_args={"connect_timeout": 5, "options":
                          f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=8000"},
        ) for _ in range(2)]
        for engine in engines:
            self.addCleanup(engine.dispose)
        Base.metadata.create_all(engines[0])
        return engines

    def test_simultaneous_refreshes_of_expired_searches_both_succeed(self):
        for key in ("search:a", "search:b"):
            write(self.engine, key, "old", NOW)
        barrier, waited = Barrier(2), set()

        # Hold both writers after their own row is written and before anything else.
        def pause_after_write(connection, _cursor, statement, *_args):
            if statement.startswith(CACHE_WRITES) and connection.engine not in waited:
                waited.add(connection.engine)
                barrier.wait(5)

        for engine in (self.engine, self.other):
            event.listen(engine, "after_cursor_execute", pause_after_write)
        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(write, (self.engine, self.other), ("search:a", "search:b"),
                              ("new a", "new b"), (LATER, LATER), timeout=30))
        self.assertEqual(read(self.engine, "search:a"), ("new a", True))
        self.assertEqual(read(self.engine, "search:b"), ("new b", True))


class CacheWriteFailureTests(CardApiTestCase):
    """A cache that cannot be written must not lose data already fetched."""

    def fail_statements(self, *prefixes):
        def fail(_connection, _cursor, statement, *_args):
            if statement.startswith(prefixes):
                raise sqlite3.OperationalError("database is locked")

        event.listen(self.engine, "before_cursor_execute", fail)

    def test_fetched_data_is_returned_when_the_cache_cannot_be_written(self):
        self.fail_statements(*CACHE_WRITES)
        with self.assertLogs("app.cards.storage", "WARNING"):
            result = self.get("/cards?q=testmon")
            self.assertEqual((len(result["cards"]), result["stale"], result["incomplete"]),
                             (2, False, False))
            self.assertFalse(self.get("/cards/sets")["incomplete"])
            self.assertEqual(self.get("/cards/filters")["rarities"], ["common", "Rare"])
        self.assertEqual(self.count(CardApiCache), 0)

    def test_failed_cleanup_keeps_the_new_entry(self):
        self.fail_statements("DELETE FROM card_api_cache")
        with self.assertLogs("app.cards.storage", "WARNING"):
            self.get("/cards?q=testmon")
        self.get("/cards?q=testmon")
        self.assertEqual(len(self.tcgdex.searches()), 1)


if __name__ == "__main__":
    unittest.main()
