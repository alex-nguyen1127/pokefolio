"""Add the card prices of the daily price list, used only by search.

No existing table or row changes.

Revision ID: 0009
Revises: 0008
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0009"
down_revision: Union[str, Sequence[str], None] = "0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX = "ix_card_list_prices_group"


def upgrade() -> None:
    op.create_table(
        "card_list_prices",
        sa.Column("provider", sa.String(50), nullable=False),
        sa.Column("external_id", sa.String(100), nullable=False),
        sa.Column("group_id", sa.String(100), nullable=False),
        sa.Column("set_name", sa.String(255), nullable=False),
        sa.Column("number", sa.String(50), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("price", sa.Numeric(12, 2), nullable=True),
        sa.Column("several", sa.Boolean(), nullable=False),
        sa.Column("saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("provider", "external_id"),
    )
    op.create_index(INDEX, "card_list_prices", ["provider", "group_id"])


def downgrade() -> None:
    op.drop_index(INDEX, table_name="card_list_prices")
    op.drop_table("card_list_prices")
