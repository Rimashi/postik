"""Public discussion threads; writes use the existing cookie and CSRF policy."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from . import models
from .auth import require_write
from .database import get_db

router = APIRouter(prefix="/api/v1/posts", tags=["comments"])


class CommentCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    parent_id: int | None = Field(default=None, gt=0)


class CommentRead(BaseModel):
    id: int
    post_id: int
    parent_id: int | None
    author_id: int
    author_username: str
    text: str
    created_at: datetime
    score: int = 0


def output(comment: models.Comment) -> CommentRead:
    return CommentRead(
        id=comment.id,
        post_id=comment.post_id,
        parent_id=comment.parent_id,
        author_id=comment.author_id,
        author_username=comment.author.username,
        text=comment.text,
        created_at=comment.created_at,
        score=comment.score,
    )


def visible_post(db: Session, post_id: int, *, lock: bool = False) -> None:
    stmt = select(models.Post.id).where(models.Post.id == post_id, models.Post.is_hidden.is_(False))
    if lock:
        stmt = stmt.with_for_update()
    if db.scalar(stmt) is None:
        raise HTTPException(404, "Публикация не найдена")


@router.get("/{post_id}/comments", response_model=list[CommentRead])
def list_comments(post_id: int, db: Session = Depends(get_db)):
    visible_post(db, post_id)
    rows = db.scalars(
        select(models.Comment)
        .join(models.Post, models.Post.id == models.Comment.post_id)
        .where(models.Comment.post_id == post_id, models.Post.is_hidden.is_(False))
        .options(selectinload(models.Comment.author))
        .order_by(models.Comment.created_at, models.Comment.id)
    ).all()
    return [output(row) for row in rows]


@router.post("/{post_id}/comments", response_model=CommentRead, status_code=201)
def create_comment(
    post_id: int,
    data: CommentCreate,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    visible_post(db, post_id, lock=True)
    if (
        data.parent_id is not None
        and db.scalar(
            select(models.Comment.id).where(
                models.Comment.id == data.parent_id, models.Comment.post_id == post_id
            )
        )
        is None
    ):
        raise HTTPException(400, "Комментарий для ответа не найден в этой публикации")
    comment = models.Comment(post_id=post_id, author=user, parent_id=data.parent_id, text=data.text)
    try:
        db.add(comment)
        db.flush()
        result = output(comment)
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Не удалось сохранить комментарий") from None
