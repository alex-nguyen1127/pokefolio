"""Add a printing and a trade date to transactions.

Additive: existing columns and values are unchanged. Existing rows get the UTC
date of ``transacted_at`` and no printing.

Revision ID: 0006
Revises: 0005
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0006"
down_revision: Union[str, Sequence[str], None] = "0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX = "ix_transactions_user_card_date"


def upgrade() -> None:
    op.add_column("transactions", sa.Column("printing", sa.Text(), nullable=True))
    op.add_column("transactions", sa.Column("traded_on", sa.Date(), nullable=True))
    utc_date = ("(transacted_at AT TIME ZONE 'UTC')::date"
                if op.get_context().dialect.name == "postgresql" else "date(transacted_at)")
    op.execute(f"UPDATE transactions SET traded_on = {utc_date}")
    # SQLite can only add these rules by rebuilding the table, which batch mode does.
    with op.batch_alter_table("transactions") as batch:
        batch.alter_column("traded_on", existing_type=sa.Date(), nullable=False,
                           server_default=sa.text("CURRENT_DATE"))
    op.create_index(INDEX, "transactions", ["user_id", "card_id", "traded_on"])


def downgrade() -> None:
    op.drop_index(INDEX, table_name="transactions")
    with op.batch_alter_table("transactions") as batch:
        batch.drop_column("traded_on")
        batch.drop_column("printing")
