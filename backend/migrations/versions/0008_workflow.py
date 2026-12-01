"""Private workspaces, moderation states and revocable warnings."""

from alembic import op
import sqlalchemy as sa

revision = "0008_workflow"
down_revision = "0007_coauthors"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "posts", sa.Column("status", sa.String(20), nullable=False, server_default="published")
    )
    op.add_column("posts", sa.Column("moderation_reason", sa.Text(), nullable=True))
    op.add_column("posts", sa.Column("draft_tags", sa.JSON(), nullable=True))
    op.add_column("posts", sa.Column("client_draft_id", sa.String(80), nullable=True))
    op.create_unique_constraint("uq_posts_client_draft_id", "posts", ["client_draft_id"])
    op.alter_column(
        "posts", "published_at", existing_type=sa.DateTime(timezone=True), nullable=True
    )
    op.execute("UPDATE posts SET status = 'blocked' WHERE is_hidden")
    op.create_check_constraint(
        "ck_posts_status", "posts", "status IN ('draft','published','revision','review','blocked')"
    )
    op.create_check_constraint(
        "ck_posts_visibility",
        "posts",
        "(status = 'published' AND NOT is_hidden AND published_at IS NOT NULL) OR (status <> 'published' AND is_hidden)",
    )
    op.create_table(
        "user_warnings",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "post_id",
            sa.BigInteger(),
            sa.ForeignKey("posts.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "moderator_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_user_warnings_user_id", "user_warnings", ["user_id"])


def downgrade():
    # Do not silently expose private drafts or discard moderation history.
    raise RuntimeError(
        "Restore a pre-0008 backup or use a reviewed forward migration; downgrade would lose workflow data"
    )
