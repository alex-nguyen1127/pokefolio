"""Migration 0006 on disposable SQLite and a disposable PostgreSQL schema only."""

from datetime import date
import os
import unittest
from uuid import uuid4

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError

from app.db.base import Base
from tests.test_cards_migration import later_migrations, migration, run

EARLIER = ("0001_create_cards_table.py", "0002_create_users_table.py",
           "0003_create_transactions_table.py", "0004_create_sessions_table.py",
           "0005_add_card_api_data.py")


def check_round_trip(test, connection):
    for name in EARLIER:
        run(connection, migration(name).upgrade)
    user_id = uuid4().hex
    connection.execute(text(
        "INSERT INTO users (id, email, password_hash, created_at) "
        "VALUES (:id, 'm@example.test', 'x', '2026-01-01')"),
        {"id": user_id})
    connection.execute(text(
        "INSERT INTO cards (id, name, set_name, card_number, created_at) "
        "VALUES ('c', 'C', 'S', '1', '2026-01-01')"))
    insert = text(
        "INSERT INTO transactions (id, user_id, card_id, type, quantity, price_per_unit, "
        "transacted_at, created_at) VALUES (:id, :user, 'c', :type, :quantity, 1.50, :at, :at)")
    # Late evening west of UTC is already the next day in UTC.
    connection.execute(insert, {"id": uuid4().hex, "user": user_id, "type": "BUY",
                                "quantity": 2, "at": "2026-03-01 23:30:00-05:00"})
    query = text("SELECT id, user_id, card_id, type, quantity, price_per_unit, "
                 "transacted_at, created_at FROM transactions")
    before = connection.execute(query).all()
    columns = [c["name"] for c in inspect(connection).get_columns("transactions")]
    revision = migration("0006_add_transaction_printing_and_date.py")
    for _ in range(2):
        run(connection, revision.upgrade)
        later = later_migrations("0006")  # The models describe the newest revision.
        for each in later:
            run(connection, each.upgrade)
        test.assertEqual(compare_metadata(MigrationContext.configure(connection),
                                          Base.metadata), [])
        for each in reversed(later):
            run(connection, each.downgrade)
        test.assertEqual(connection.execute(query).all(), before)
        printing, traded_on = connection.execute(text(
            "SELECT printing, traded_on FROM transactions")).one()
        test.assertEqual((printing, str(traded_on)), (None, "2026-03-02"))
        # The original rules survive, and a row without a date gets today's.
        for bad in ({"type": "GIFT", "quantity": 1}, {"type": "BUY", "quantity": 0}):
            with test.assertRaises(IntegrityError), connection.begin_nested():
                connection.execute(insert, bad | {
                    "id": uuid4().hex, "user": user_id, "at": "2026-03-01"})
        with connection.begin_nested() as savepoint:
            new_id = uuid4().hex
            connection.execute(text(
                "INSERT INTO transactions (id, user_id, card_id, type, quantity, price_per_unit, "
                "transacted_at, created_at) VALUES (:id, :user, 'c', 'BUY', 1, 1, "
                "'2026-01-01', '2026-01-01')"), {"id": new_id, "user": user_id})
            stored = connection.scalar(text(
                "SELECT traded_on FROM transactions WHERE id = :id"), {"id": new_id})
            test.assertLessEqual(abs((date.fromisoformat(str(stored)) - date.today()).days), 1)
            savepoint.rollback()
        run(connection, revision.downgrade)
        test.assertEqual([c["name"] for c in inspect(connection).get_columns("transactions")],
                         columns)
        test.assertEqual(connection.execute(query).all(), before)


class TransactionMigrationTests(unittest.TestCase):
    def test_upgrade_and_downgrade_on_sqlite(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            check_round_trip(self, connection)


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLTransactionMigrationTests(unittest.TestCase):
    def test_upgrade_and_downgrade_in_a_disposable_schema(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "portfoliomigration_" + uuid4().hex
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
        with engine.begin() as connection:
            self.assertEqual(connection.scalar(text("SELECT current_schema()")), schema)
            check_round_trip(self, connection)


if __name__ == "__main__":
    unittest.main()
