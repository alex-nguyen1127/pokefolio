"""Add market price history, starting with the prices already saved.

Additive: existing tables and rows are unchanged. Each saved price is copied,
dated when its card was last checked, or else by its own provider time. A price
with neither has no known date and is not copied.

Revision ID: 0007
Revises: 0006
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0007"
down_revision: Union[str, Sequence[str], None] = "0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLE = "card_price_history"
INDEX = "ix_card_price_history_card_saved"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("card_id", sa.String(50), nullable=False),
        sa.Column("source", sa.String(50), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("printing", sa.String(100), nullable=False),
        sa.Column("market", sa.Numeric(12, 2), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["card_id"], ["cards.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(INDEX, TABLE, ["card_id", "saved_at"])
    op.execute(
        f"INSERT INTO {TABLE} "
        "(card_id, source, currency, printing, market, updated_at, saved_at) "
        "SELECT p.card_id, p.source, p.currency, p.printing, p.market, p.updated_at, "
        "COALESCE(c.checked_at, p.updated_at) "
        "FROM card_prices p JOIN cards c ON c.id = p.card_id "
        "WHERE COALESCE(c.checked_at, p.updated_at) IS NOT NULL"
    )


def downgrade() -> None:
    op.drop_index(INDEX, table_name=TABLE)
    op.drop_table(TABLE)
