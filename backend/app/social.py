"""Account-scoped social actions. All writes are explicit, idempotent and CSRF protected."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.orm import Session

from . import models
from .auth import require_user, require_write
from .comments import visible_post
from .database import get_db

router = APIRouter(prefix="/api/v1/social", tags=["social"])


class Toggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool


class Vote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: StrictInt = Field(ge=-1, le=1)


def lock_user(db, user):
    # Serialize concurrent mutations by the same account, including from different devices.
    if (
        db.scalar(
            select(models.User.id)
            .where(models.User.id == user.id, models.User.is_active.is_(True))
            .with_for_update(key_share=True)
        )
        is None
    ):
        raise HTTPException(401, "Аккаунт недоступен")


def membership(db, table, column, user_id, target_id, enabled):
    condition = (table.c.user_id == user_id) & (column == target_id)
    if enabled:
        if db.scalar(select(column).where(condition)) is None:
            db.execute(insert(table).values(user_id=user_id, **{column.name: target_id}))
    else:
        db.execute(delete(table).where(condition))
    db.commit()
    return {"enabled": enabled}


def vote(db, table, column, user_id, target_id, value):
    condition = (table.c.user_id == user_id) & (column == target_id)
    if value == 0:
        db.execute(delete(table).where(condition))
    elif db.scalar(select(table.c.value).where(condition)) is None:
        db.execute(insert(table).values(user_id=user_id, value=value, **{column.name: target_id}))
    else:
        db.execute(update(table).where(condition).values(value=value))
    score = db.scalar(select(func.coalesce(func.sum(table.c.value), 0)).where(column == target_id))
    db.commit()
    return {"value": value, "score": score}


@router.get("/me")
def social_me(user: models.User = Depends(require_user), db: Session = Depends(get_db)):
    def ids(table, column):
        return list(db.scalars(select(column).where(table.c.user_id == user.id)))

    def votes(table, column):
        return dict(
            db.execute(select(column, table.c.value).where(table.c.user_id == user.id)).all()
        )

    return {
        "following": ids(models.user_follows, models.user_follows.c.author_id),
        "saved": ids(models.post_bookmarks, models.post_bookmarks.c.post_id),
        "interests": ids(models.user_interests, models.user_interests.c.topic_id),
        "votes": votes(models.post_votes, models.post_votes.c.post_id),
        "comment_votes": votes(models.comment_votes, models.comment_votes.c.comment_id),
    }


@router.put("/follows/{author_id}")
def follow(
    author_id: int,
    data: Toggle,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    if author_id == user.id:
        raise HTTPException(400, "Нельзя подписаться на себя")
    lock_user(db, user)
    if (
        data.enabled
        and db.scalar(
            select(models.User.id).where(
                models.User.id == author_id, models.User.is_active.is_(True)
            )
        )
        is None
    ):
        raise HTTPException(404, "Автор не найден")
    return membership(
        db, models.user_follows, models.user_follows.c.author_id, user.id, author_id, data.enabled
    )


@router.put("/posts/{post_id}/follows")
def follow_post_authors(
    post_id: int,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    """Subscribe to all active, confirmed authors; never remove existing subscriptions."""
    lock_user(db, user)
    visible_post(db, post_id, lock=True)
    author_ids = (
        select(models.Post.author_id.label("author_id"))
        .where(models.Post.id == post_id)
        .union(
            select(models.PostCoauthor.user_id).where(
                models.PostCoauthor.post_id == post_id,
                models.PostCoauthor.status == "accepted",
            )
        )
    )
    targets = set(
        db.scalars(
            select(models.User.id).where(
                models.User.id.in_(author_ids),
                models.User.id != user.id,
                models.User.is_active.is_(True),
            )
        )
    )
    table = models.user_follows
    following = set(db.scalars(select(table.c.author_id).where(table.c.user_id == user.id)))
    for author_id in sorted(targets - following):
        db.execute(insert(table).values(user_id=user.id, author_id=author_id))
    db.commit()
    return {"following": sorted(following | targets), "author_ids": sorted(targets)}


@router.put("/bookmarks/{post_id}")
def bookmark(
    post_id: int,
    data: Toggle,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    lock_user(db, user)
    if data.enabled:
        visible_post(db, post_id, lock=True)
    return membership(
        db, models.post_bookmarks, models.post_bookmarks.c.post_id, user.id, post_id, data.enabled
    )


@router.put("/interests/{topic_id}")
def interest(
    topic_id: int,
    data: Toggle,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    lock_user(db, user)
    if (
        data.enabled
        and db.scalar(
            select(models.Topic.id)
            .where(models.Topic.id == topic_id, models.Topic.is_active.is_(True))
            .with_for_update()
        )
        is None
    ):
        raise HTTPException(404, "Тема не найдена")
    return membership(
        db, models.user_interests, models.user_interests.c.topic_id, user.id, topic_id, data.enabled
    )


@router.put("/posts/{post_id}/vote")
def post_vote(
    post_id: int,
    data: Vote,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    lock_user(db, user)
    visible_post(db, post_id, lock=True)
    return vote(db, models.post_votes, models.post_votes.c.post_id, user.id, post_id, data.value)


@router.put("/comments/{comment_id}/vote")
def comment_vote(
    comment_id: int,
    data: Vote,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    lock_user(db, user)
    post_id = db.scalar(select(models.Comment.post_id).where(models.Comment.id == comment_id))
    if post_id is None:
        raise HTTPException(404, "Комментарий не найден")
    visible_post(db, post_id, lock=True)
    return vote(
        db, models.comment_votes, models.comment_votes.c.comment_id, user.id, comment_id, data.value
    )
