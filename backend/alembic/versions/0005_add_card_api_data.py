"""Add card details, sets, external IDs, prices and the provider cache.

Additive only: existing columns, rows and IDs are unchanged.

Revision ID: 0005
Revises: 0004
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0005"
down_revision: Union[str, Sequence[str], None] = "0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _card_columns() -> list[sa.Column]:
    return [
        sa.Column("set_id", sa.String(length=50), nullable=True),
        sa.Column("card_type", sa.String(length=20), nullable=True),
        sa.Column("pokemon_types", sa.String(length=200), nullable=True),
        sa.Column("rarity", sa.String(length=100), nullable=True),
        sa.Column("hp", sa.Integer(), nullable=True),
        sa.Column("artist", sa.String(length=255), nullable=True),
        sa.Column("image_large_url", sa.Text(), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checked_provider", sa.String(length=50), nullable=True),
    ]


def upgrade() -> None:
    op.create_table(
        "card_sets",
        sa.Column("id", sa.String(length=50), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("series", sa.String(length=255), nullable=True),
        sa.Column("display_order", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    for column in _card_columns():
        op.add_column("cards", column)
    op.create_table(
        "card_external_ids",
        sa.Column("provider", sa.String(length=50), nullable=False),
        sa.Column("external_id", sa.String(length=100), nullable=False),
        sa.Column("card_id", sa.String(length=50), nullable=False),
        sa.ForeignKeyConstraint(["card_id"], ["cards.id"]),
        sa.PrimaryKeyConstraint("provider", "external_id"),
        sa.UniqueConstraint("card_id", "provider", name="uq_card_external_ids_card"),
    )
    op.create_table(
        "card_set_external_ids",
        sa.Column("provider", sa.String(length=50), nullable=False),
        sa.Column("external_id", sa.String(length=100), nullable=False),
        sa.Column("set_id", sa.String(length=50), nullable=False),
        sa.ForeignKeyConstraint(["set_id"], ["card_sets.id"]),
        sa.PrimaryKeyConstraint("provider", "external_id"),
        sa.UniqueConstraint("set_id", "provider", name="uq_card_set_external_ids_set"),
    )
    op.create_table(
        "card_prices",
        sa.Column("card_id", sa.String(length=50), nullable=False),
        sa.Column("source", sa.String(length=50), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("printing", sa.String(length=100), nullable=False),
        sa.Column("low", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("mid", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("high", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("market", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["card_id"], ["cards.id"]),
        sa.PrimaryKeyConstraint("card_id", "source", "currency", "printing"),
    )
    op.create_table(
        "card_api_cache",
        sa.Column("provider", sa.String(length=50), nullable=False),
        sa.Column("key", sa.String(length=200), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("provider", "key"),
    )


def downgrade() -> None:
    """Remove only what this revision added. Cards created since then remain."""
    op.drop_table("card_api_cache")
    op.drop_table("card_prices")
    op.drop_table("card_set_external_ids")
    op.drop_table("card_external_ids")
    # Batch mode is plain ALTER TABLE on PostgreSQL; SQLite has to rebuild cards.
    with op.batch_alter_table("cards") as batch:
        for column in reversed(_card_columns()):
            batch.drop_column(column.name)
    op.drop_table("card_sets")
