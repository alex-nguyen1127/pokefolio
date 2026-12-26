"""Migration 0005 on disposable SQLite and a disposable PostgreSQL schema only."""

from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path
import unittest
from uuid import uuid4

from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from app.db.base import Base
import app.models  # noqa: F401 -- register every table

BACKEND = Path(__file__).resolve().parents[1]
NEW_TABLES = {"card_sets", "card_external_ids", "card_set_external_ids",
              "card_prices", "card_api_cache"}


def migration(name):
    spec = spec_from_file_location(f"card_migration_{name[:4]}",
                                   BACKEND / "alembic/versions" / name)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(connection, action):
    with Operations.context(MigrationContext.configure(connection)):
        action()


def later_migrations(revision):
    """Every migration after ``revision``, oldest first."""
    config = Config(str(BACKEND / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND / "alembic"))
    scripts = ScriptDirectory.from_config(config).iterate_revisions("heads", revision)
    return [migration(Path(script.path).name) for script in reversed(list(scripts))]


def check_round_trip(test, connection):
    """Upgrade over existing rows, compare with the models, then downgrade."""
    for name in ("0001_create_cards_table.py", "0002_create_users_table.py",
                 "0003_create_transactions_table.py", "0004_create_sessions_table.py"):
        run(connection, migration(name).upgrade)
    user_id, now = uuid4(), datetime.now(timezone.utc).isoformat()
    connection.execute(text(
        "INSERT INTO users (id, email, password_hash, created_at) "
        "VALUES (:id, 'm@example.test', 'unused', :now)"), {"id": user_id.hex, "now": now})
    connection.execute(text(
        "INSERT INTO cards (id, name, set_name, card_number, created_at) "
        "VALUES ('brs-154', 'Old', 'Old set', '154', :now)"), {"now": now})
    connection.execute(text(
        "INSERT INTO transactions (id, user_id, card_id, type, quantity, price_per_unit, "
        "transacted_at, created_at) VALUES (:id, :user, 'brs-154', 'BUY', 2, 1.50, :now, :now)"),
        {"id": uuid4().hex, "user": user_id.hex, "now": now})
    queries = (
        "SELECT id, name, set_name, card_number, image_url, created_at FROM cards",
        "SELECT * FROM transactions",
    )
    before = [connection.execute(text(q)).all() for q in queries]
    tables = set(inspect(connection).get_table_names())
    columns = [c["name"] for c in inspect(connection).get_columns("cards")]

    revision = migration("0005_add_card_api_data.py")
    newer = migration("0006_add_transaction_printing_and_date.py")
    for _ in range(2):  # A downgrade leaves the database ready to upgrade again.
        run(connection, revision.upgrade)
        test.assertEqual(set(inspect(connection).get_table_names()), tables | NEW_TABLES)
        run(connection, newer.upgrade)
        later = later_migrations("0006")  # The models describe the newest revision.
        for each in later:
            run(connection, each.upgrade)
        test.assertEqual(compare_metadata(MigrationContext.configure(connection), Base.metadata), [])
        for each in reversed(later):
            run(connection, each.downgrade)
        run(connection, newer.downgrade)
        test.assertEqual([connection.execute(text(q)).all() for q in queries], before)
        test.assertEqual(connection.scalar(text("SELECT set_id FROM cards")), None)
        run(connection, revision.downgrade)
        test.assertEqual(set(inspect(connection).get_table_names()), tables)
        test.assertEqual([c["name"] for c in inspect(connection).get_columns("cards")], columns)
        test.assertEqual([connection.execute(text(q)).all() for q in queries], before)


class CardMigrationTests(unittest.TestCase):
    def test_revision_follows_sessions(self):
        config = Config(str(BACKEND / "alembic.ini"))
        config.set_main_option("script_location", str(BACKEND / "alembic"))
        scripts = ScriptDirectory.from_config(config)
        self.assertEqual(scripts.get_revision("0005").down_revision, "0004")

    def test_upgrade_and_downgrade_on_sqlite(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            check_round_trip(self, connection)


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLCardMigrationTests(unittest.TestCase):
    def test_upgrade_and_downgrade_in_a_disposable_schema(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "cardmigration_" + uuid4().hex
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
