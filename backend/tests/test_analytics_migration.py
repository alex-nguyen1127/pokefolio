"""Migration 0007 on disposable SQLite and a disposable PostgreSQL schema only."""

from datetime import datetime, timezone
from decimal import Decimal
import os
import unittest
from uuid import uuid4
from zoneinfo import ZoneInfo

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.cards import storage
from app.cards.types import CardDetail, CardSummary
from app.db.base import Base
from app.models import CardPriceHistory
from app.services.analytics import get_breakdown, get_performance
from app.services.daily_prices import DailyPriceCheck
from tests.test_cards_migration import later_migrations, migration, run
from tests.test_portfolio_migration import EARLIER

SIXTH = "0006_add_transaction_printing_and_date.py"
SEVENTH = "0007_add_card_price_history.py"


def check_round_trip(test, connection):
    for name in (*EARLIER, SIXTH):
        run(connection, migration(name).upgrade)
    connection.execute(text(
        "INSERT INTO cards (id, name, set_name, card_number, created_at, checked_at) VALUES "
        "('checked', 'C', 'S', '1', '2026-01-01', '2026-02-03 04:05:06+00:00'), "
        "('unchecked', 'U', 'S', '2', '2026-01-01', NULL)"))
    connection.execute(text(
        "INSERT INTO card_prices (card_id, source, currency, printing, market, updated_at) VALUES "
        "('checked', 't', 'USD', 'holofoil', 1.25, '2026-01-09 00:00:00+00:00'), "
        "('checked', 't', 'USD', 'normal', NULL, NULL), "
        "('unchecked', 't', 'USD', 'holofoil', 2.00, '2026-01-08 00:00:00+00:00'), "
        "('unchecked', 't', 'USD', 'normal', 3.00, NULL)"))
    queries = ("SELECT * FROM cards ORDER BY id", "SELECT * FROM card_prices ORDER BY 1, 4")
    before = [connection.execute(text(q)).all() for q in queries]
    tables = set(inspect(connection).get_table_names())
    revision = migration(SEVENTH)
    for _ in range(2):
        run(connection, revision.upgrade)
        test.assertEqual(set(inspect(connection).get_table_names()),
                         tables | {"card_price_history"})
        later = later_migrations("0007")  # The models describe the newest revision.
        for each in later:
            run(connection, each.upgrade)
        test.assertEqual(compare_metadata(MigrationContext.configure(connection),
                                          Base.metadata), [])
        for each in reversed(later):
            run(connection, each.downgrade)
        copied = connection.execute(text(
            "SELECT card_id, printing, market, saved_at FROM card_price_history "
            "ORDER BY card_id, printing")).all()
        # Dated by the last check, else the provider's time; undated rows are left out.
        test.assertEqual(
            [(c, p, None if m is None else float(m), str(at)[:10]) for c, p, m, at in copied],
            [("checked", "holofoil", 1.25, "2026-02-03"), ("checked", "normal", None, "2026-02-03"),
             ("unchecked", "holofoil", 2.0, "2026-01-08")])
        test.assertEqual([connection.execute(text(q)).all() for q in queries], before)
        run(connection, revision.downgrade)
        test.assertEqual(set(inspect(connection).get_table_names()), tables)
        test.assertEqual([connection.execute(text(q)).all() for q in queries], before)


class AnalyticsMigrationTests(unittest.TestCase):
    def test_upgrade_copies_prices_and_downgrade_on_sqlite(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            check_round_trip(self, connection)


@unittest.skipUnless(os.environ.get("POKEFOLIO_TEST_DATABASE_URL"),
                     "Set POKEFOLIO_TEST_DATABASE_URL for isolated PostgreSQL testing")
class PostgreSQLAnalyticsTests(unittest.TestCase):
    def setUp(self):
        url = make_url(os.environ["POKEFOLIO_TEST_DATABASE_URL"])
        self.assertEqual(url.drivername, "postgresql+psycopg")
        self.assertEqual(url.database, "pokefolio_test",
                         "Refusing any database other than pokefolio_test")
        schema = "analytics_" + uuid4().hex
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
        self.engine = create_engine(
            url, hide_parameters=True,
            connect_args={"connect_timeout": 5, "options":
                          f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=8000"},
        )
        self.addCleanup(self.engine.dispose)
        with self.engine.connect() as connection:
            self.assertEqual(connection.scalar(text("SELECT current_schema()")), schema)

    def test_migration_in_a_disposable_schema(self):
        with self.engine.begin() as connection:
            check_round_trip(self, connection)

    def test_history_analytics_and_due_cards_on_postgresql(self):
        with self.engine.begin() as connection:
            for name in (*EARLIER, SIXTH, SEVENTH):
                run(connection, migration(name).upgrade)
            for each in later_migrations("0007"):
                run(connection, each.upgrade)
            user = uuid4()
            connection.execute(text(
                "INSERT INTO users (id, email, password_hash) VALUES (:id, 'a@example.test', 'x')"),
                {"id": user})
            connection.execute(text(
                "INSERT INTO cards (id, name, set_name, card_number) VALUES ('c', 'C', 'S', '1')"))
            connection.execute(text(
                "INSERT INTO card_external_ids (provider, external_id, card_id) "
                "VALUES ('tcgdex', 'x-1', 'c')"))
            connection.execute(text(
                "INSERT INTO transactions (id, user_id, card_id, type, quantity, price_per_unit, "
                "traded_on) VALUES (:id, :user, 'c', 'BUY', 2, 1.00, '2026-06-01')"),
                {"id": uuid4(), "user": user})
        first = datetime(2026, 6, 1, 23, tzinfo=timezone.utc)
        summary = CardSummary("x-1", "C", "1", "x", "S")
        with Session(self.engine) as session:
            for when in (first, first.replace(day=2)):
                storage.save_detail(session, "tcgdex", "c", CardDetail(summary), None, when)
            self.assertEqual(session.scalars(select(CardPriceHistory)).all(), [])
        with Session(self.engine) as session, session.begin():
            session.add(CardPriceHistory(card_id="c", source="t", currency="USD",
                                         printing="holofoil", market=Decimal("5.00"),
                                         saved_at=first))
        with Session(self.engine) as session:
            storage.save_detail(session, "tcgdex", "c", CardDetail(summary), None,
                                first.replace(day=3))
        with Session(self.engine) as session:
            self.assertEqual(get_breakdown(session, user)["owned_count"], 1)
            result = get_performance(session, user, "all", ZoneInfo("Asia/Tokyo"),
                                     first.replace(day=3))
            self.assertEqual(result["points"][-1]["date"].day, 4)
        check = DailyPriceCheck(lambda: Session(self.engine), None, None, {},
                                clock=lambda: first.replace(day=5))
        self.assertEqual(check._due("tcgdex"), [("c", "x-1")])


if __name__ == "__main__":
    unittest.main()
