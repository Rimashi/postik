"""Persist follows, votes, bookmarks and interests without rewriting existing data."""

from alembic import op
import sqlalchemy as sa

revision = "0006_social"
down_revision = "0005_comments"
branch_labels = None
depends_on = None

TABLES = (
    (
        "user_follows",
        "author_id",
        "users",
        "user_id <> author_id",
        "ck_user_follows_not_self",
        False,
    ),
    ("post_votes", "post_id", "posts", "value IN (-1, 1)", "ck_post_votes_value", True),
    ("comment_votes", "comment_id", "comments", "value IN (-1, 1)", "ck_comment_votes_value", True),
    ("post_bookmarks", "post_id", "posts", None, None, False),
    ("user_interests", "topic_id", "topics", None, None, False),
)


def upgrade():
    for name, target, foreign, check, constraint, has_value in TABLES:
        columns = [
            sa.Column(
                "user_id",
                sa.BigInteger(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column(
                target,
                sa.BigInteger(),
                sa.ForeignKey(f"{foreign}.id", ondelete="CASCADE"),
                primary_key=True,
            ),
        ]
        if has_value:
            columns.append(sa.Column("value", sa.BigInteger(), nullable=False))
        if check:
            columns.append(sa.CheckConstraint(check, name=constraint))
        op.create_table(name, *columns)
        op.create_index(f"ix_{name}_{target}", name, [target])


def downgrade():
    for name, *_ in reversed(TABLES):
        op.drop_table(name)
