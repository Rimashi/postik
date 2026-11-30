"""Reversible post moderation and administrative audit."""

from alembic import op
import sqlalchemy as sa

revision = "0004_admin"
down_revision = "0003_views_and_usernames"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "posts", sa.Column("is_hidden", sa.Boolean(), nullable=False, server_default="false")
    )
    op.create_table(
        "admin_audit",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("actor", sa.String(32), nullable=False),
        sa.Column("actor_id", sa.BigInteger(), nullable=True),
        sa.Column("action", sa.String(40), nullable=False),
        sa.Column("target_type", sa.String(20), nullable=False),
        sa.Column("target_id", sa.BigInteger(), nullable=False),
        sa.Column("details", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )


def downgrade():
    op.drop_table("admin_audit")
    op.drop_column("posts", "is_hidden")
