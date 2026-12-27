"""Migration 0008 on disposable SQLite and a disposable PostgreSQL schema only."""

import unittest
from uuid import uuid4

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from app.db.base import Base
from tests import test_analytics_migration
from tests.test_analytics_migration import SEVENTH, SIXTH
from tests.test_cards_migration import later_migrations, migration, run
from tests.test_portfolio_migration import EARLIER

EIGHTH = "0008_add_sealed_products.py"
NEW_TABLES = {"sealed_products", "sealed_external_ids", "sealed_prices",
              "sealed_price_history", "sealed_sync"}
QUERY = ("SELECT id, user_id, card_id, type, quantity, price_per_unit, transacted_at, "
         "created_at, printing, traded_on FROM transactions ORDER BY quantity")


def schema(connection):
    """Every column, constraint, index and default of transactions."""
    found = inspect(connection)
    return (
        [(c["name"], str(c["type"]), c["nullable"], c["default"])
         for c in found.get_columns("transactions")],
        sorted((c["name"], c["sqltext"]) for c in found.get_check_constraints("transactions")),
        sorted((tuple(f["constrained_columns"]), f["referred_table"])
               for f in found.get_foreign_keys("transactions")),
        sorted((i["name"], tuple(i["column_names"]), bool(i["unique"]))
               for i in found.get_indexes("transactions")),
        found.get_pk_constraint("transactions")["constrained_columns"],
    )


def check_round_trip(test, connection):
    for name in (*EARLIER, SIXTH, SEVENTH):
        run(connection, migration(name).upgrade)
    user = uuid4().hex
    connection.execute(text(
        "INSERT INTO users (id, email, password_hash, created_at) "
        "VALUES (:id, 'm@example.test', 'x', '2026-01-01')"), {"id": user})
    connection.execute(text(
        "INSERT INTO cards (id, name, set_name, card_number, created_at) "
        "VALUES ('c', 'C', 'S', '1', '2026-01-01')"))
    insert = ("INSERT INTO transactions (id, user_id, {columns}, quantity, price_per_unit, "
              "transacted_at, created_at) VALUES (:id, :user, {values}, :quantity, 1.50, "
              "'2026-01-01', '2026-01-01')")

    def add(quantity, columns="card_id, type", values="'c', 'BUY'"):
        new_id = uuid4().hex
        connection.execute(text(insert.format(columns=columns, values=values)),
                           {"id": new_id, "user": user, "quantity": quantity})
        return new_id

    add(1)
    add(2)
    rows = connection.execute(text(QUERY)).all()
    before = schema(connection)
    tables = set(inspect(connection).get_table_names())
    revision = migration(EIGHTH)
    for _ in range(2):
        run(connection, revision.upgrade)
        test.assertEqual(set(inspect(connection).get_table_names()), tables | NEW_TABLES)
        for each in later_migrations("0008"):
            run(connection, each.upgrade)
        test.assertEqual(compare_metadata(MigrationContext.configure(connection),
                                          Base.metadata), [])
        test.assertEqual(connection.execute(text(QUERY)).all(), rows)
        connection.execute(text(
            "INSERT INTO sealed_products (id, name, type, set_name, last_seen_at) "
            "VALUES ('p', 'P', 'Tin', 'S', '2026-01-01')"))
        with connection.begin_nested() as savepoint:
            opening = add(3, "sealed_product_id, type", "'p', 'OPEN'")
            add(1, "card_id, type, opened_from", f"'c', 'BUY', '{opening}'")
            for columns, values in (
                    ("type", "'BUY'"), ("card_id, sealed_product_id, type", "'c', 'p', 'BUY'"),
                    ("card_id, type", "'c', 'OPEN'"), ("card_id, type", "'c', 'GIFT'"),
                    ("card_id, type, opened_from", f"'c', 'SELL', '{opening}'"),
                    ("sealed_product_id, type, opened_from", f"'p', 'BUY', '{opening}'")):
                with test.assertRaises(IntegrityError, msg=columns), connection.begin_nested():
                    add(1, columns, values)
            with test.assertRaises(IntegrityError), connection.begin_nested():
                add(0)
            with_sealed = connection.execute(text(QUERY)).all()
            for each in reversed(later_migrations("0008")):
                run(connection, each.downgrade)
            with test.assertRaisesRegex(RuntimeError, "refusing"):
                run(connection, revision.downgrade)
            test.assertEqual(connection.execute(text(QUERY)).all(), with_sealed)
            test.assertEqual(set(inspect(connection).get_table_names()), tables | NEW_TABLES)
            for each in later_migrations("0008"):
                run(connection, each.upgrade)
            test.assertEqual(compare_metadata(MigrationContext.configure(connection),
                                              Base.metadata), [])
            savepoint.rollback()
        connection.execute(text("DELETE FROM sealed_products"))
        for each in reversed(later_migrations("0008")):
            run(connection, each.downgrade)
        run(connection, revision.downgrade)
        test.assertEqual(set(inspect(connection).get_table_names()), tables)
        test.assertEqual(schema(connection), before)
        test.assertEqual(connection.execute(text(QUERY)).all(), rows)


def check_key_enforced(test, engine):
    """A migrated database refuses a transaction for a product that does not exist."""
    with engine.begin() as connection:
        for name in (*EARLIER, SIXTH, SEVENTH):
            run(connection, migration(name).upgrade)
        for each in later_migrations("0007"):
            run(connection, each.upgrade)
    user = uuid4().hex
    with engine.connect() as connection:
        if connection.dialect.name == "sqlite":  # Off unless asked for.
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            test.assertEqual(connection.exec_driver_sql("PRAGMA foreign_keys").scalar(), 1)
        connection.execute(text(
            "INSERT INTO users (id, email, password_hash, created_at) "
            "VALUES (:id, 'k@example.test', 'x', '2026-01-01')"), {"id": user})
        with test.assertRaisesRegex(IntegrityError, "(?i)foreign key"):
            connection.execute(text(
                "INSERT INTO transactions (id, user_id, sealed_product_id, type, quantity, "
                "price_per_unit, transacted_at, created_at) VALUES (:id, :user, 'missing', "
                "'BUY', 1, 1, '2026-01-01', '2026-01-01')"), {"id": uuid4().hex, "user": user})


class SealedMigrationTests(unittest.TestCase):
    def test_a_migrated_database_enforces_the_product_key_on_sqlite(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        check_key_enforced(self, engine)

    def test_upgrade_and_downgrade_on_sqlite(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            check_round_trip(self, connection)


class PostgreSQLSealedMigrationTests(test_analytics_migration.PostgreSQLAnalyticsTests):
    """The guarded disposable schema of the analytics tests, without repeating its tests."""

    test_history_analytics_and_due_cards_on_postgresql = None

    def test_a_migrated_schema_enforces_the_product_key(self):
        check_key_enforced(self, self.engine)

    def test_migration_in_a_disposable_schema(self):
        with self.engine.begin() as connection:
            check_round_trip(self, connection)


if __name__ == "__main__":
    unittest.main()
