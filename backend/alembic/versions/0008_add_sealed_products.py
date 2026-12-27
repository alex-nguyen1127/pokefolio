"""Add sealed products, and let transactions hold them.

Existing rows are unchanged. ``card_id`` may now be empty, exactly one of
``card_id`` and ``sealed_product_id`` is set, ``type`` also allows ``OPEN`` and a
card purchase may name the opening it was pulled from. SQLite cannot change these
rules in place, so it rebuilds the table. The downgrade refuses while sealed
transactions exist.

Revision ID: 0008
Revises: 0007
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0008"
down_revision: Union[str, Sequence[str], None] = "0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

HISTORY_INDEX = "ix_sealed_price_history_product_saved"
INDEXES = (
    ("ix_transactions_sealed_product_id", ["sealed_product_id"]),
    ("ix_transactions_opened_from", ["opened_from"]),
    ("ix_transactions_user_sealed_date", ["user_id", "sealed_product_id", "traded_on"]),
)
NEW_RULES = (
    ("ck_transactions_one_item", "(card_id IS NULL) <> (sealed_product_id IS NULL)"),
    ("ck_transactions_open_sealed", "type <> 'OPEN' OR sealed_product_id IS NOT NULL"),
    ("ck_transactions_pull", "opened_from IS NULL OR (type = 'BUY' AND card_id IS NOT NULL)"),
)


def _money(name: str) -> sa.Column:
    return sa.Column(name, sa.Numeric(12, 2), nullable=True)


def _moment(name: str, nullable: bool = True) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _product() -> tuple:
    return (sa.Column("sealed_product_id", sa.String(50), nullable=False),
            sa.ForeignKeyConstraint(["sealed_product_id"], ["sealed_products.id"]))


def upgrade() -> None:
    op.create_table(
        "sealed_products",
        sa.Column("id", sa.String(50), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("type", sa.String(20), nullable=False),
        sa.Column("set_name", sa.String(255), nullable=False),
        sa.Column("set_id", sa.String(50), nullable=True),
        sa.Column("image_url", sa.Text(), nullable=True),
        sa.Column("released_on", sa.Date(), nullable=True),
        _moment("last_seen_at", nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    column, constraint = _product()
    op.create_table(
        "sealed_external_ids",
        sa.Column("provider", sa.String(50), nullable=False),
        sa.Column("external_id", sa.String(100), nullable=False),
        column,
        sa.Column("group_id", sa.String(100), nullable=False),
        constraint,
        sa.PrimaryKeyConstraint("provider", "external_id"),
        sa.UniqueConstraint("sealed_product_id", "provider",
                            name="uq_sealed_external_ids_product"),
    )
    column, constraint = _product()
    op.create_table(
        "sealed_prices",
        column,
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        _money("low"), _money("mid"), _money("high"), _money("market"),
        _moment("updated_at"), _moment("saved_at", nullable=False),
        constraint,
        sa.PrimaryKeyConstraint("sealed_product_id", "source", "currency"),
    )
    column, constraint = _product()
    op.create_table(
        "sealed_price_history",
        sa.Column("id", sa.Integer(), nullable=False),
        column,
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        _money("market"),
        _moment("updated_at"), _moment("saved_at", nullable=False),
        constraint,
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(HISTORY_INDEX, "sealed_price_history", ["sealed_product_id", "saved_at"])
    op.create_table(
        "sealed_sync",
        sa.Column("provider", sa.String(50), nullable=False),
        sa.Column("group_id", sa.String(100), nullable=False),
        sa.Column("published", sa.String(40), nullable=True),
        sa.Column("modified", sa.String(40), nullable=True),
        _moment("synced_at"),
        sa.Column("request_day", sa.Date(), nullable=True),
        sa.Column("request_count", sa.Integer(), nullable=False),
        sa.Column("lease_owner", sa.String(32), nullable=True),
        _moment("lease_until"),
        sa.PrimaryKeyConstraint("provider", "group_id"),
    )

    with op.batch_alter_table("transactions") as batch:
        batch.alter_column("card_id", existing_type=sa.String(50), nullable=True)
        batch.add_column(sa.Column("sealed_product_id", sa.String(50), nullable=True))
        batch.add_column(sa.Column("opened_from", sa.Uuid(), nullable=True))
        batch.create_foreign_key("fk_transactions_sealed_product", "sealed_products",
                                 ["sealed_product_id"], ["id"])
        batch.create_foreign_key("fk_transactions_opened_from", "transactions",
                                 ["opened_from"], ["id"])
        batch.drop_constraint("ck_transactions_type", type_="check")
        batch.create_check_constraint("ck_transactions_type", "type IN ('BUY', 'SELL', 'OPEN')")
        for name, rule in NEW_RULES:
            batch.create_check_constraint(name, rule)
    for name, columns in INDEXES:
        op.create_index(name, "transactions", columns)


def downgrade() -> None:
    # Checked before anything changes, so that a refusal leaves everything as it was.
    if op.get_context().as_sql:
        raise RuntimeError("Downgrading 0008 needs a database to check for sealed transactions")
    if op.get_bind().scalar(sa.text(
            "SELECT COUNT(*) FROM transactions WHERE sealed_product_id IS NOT NULL "
            "OR opened_from IS NOT NULL OR type = 'OPEN'")):
        raise RuntimeError("Sealed transactions or openings exist; refusing to discard them")

    for name, _ in INDEXES:
        op.drop_index(name, table_name="transactions")
    with op.batch_alter_table("transactions") as batch:
        for name, _ in NEW_RULES:
            batch.drop_constraint(name, type_="check")
        batch.drop_constraint("ck_transactions_type", type_="check")
        batch.create_check_constraint("ck_transactions_type", "type IN ('BUY', 'SELL')")
        batch.drop_constraint("fk_transactions_opened_from", type_="foreignkey")
        batch.drop_constraint("fk_transactions_sealed_product", type_="foreignkey")
        batch.drop_column("opened_from")
        batch.drop_column("sealed_product_id")
        batch.alter_column("card_id", existing_type=sa.String(50), nullable=False)
    op.drop_table("sealed_sync")
    op.drop_index(HISTORY_INDEX, table_name="sealed_price_history")
    op.drop_table("sealed_price_history")
    op.drop_table("sealed_prices")
    op.drop_table("sealed_external_ids")
    op.drop_table("sealed_products")
