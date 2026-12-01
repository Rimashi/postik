"""Add opt-in coauthors and optimistic edit revisions."""

from alembic import op
import sqlalchemy as sa

revision = "0007_coauthors"
down_revision = "0006_social"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "posts", sa.Column("edit_revision", sa.BigInteger(), nullable=False, server_default="1")
    )
    op.create_table(
        "post_coauthors",
        sa.Column(
            "post_id",
            sa.BigInteger(),
            sa.ForeignKey("posts.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("status IN ('pending', 'accepted')", name="ck_post_coauthors_status"),
    )
    op.create_index("ix_post_coauthors_user_id", "post_coauthors", ["user_id"])


def downgrade():
    op.drop_table("post_coauthors")
    op.drop_column("posts", "edit_revision")
