"""Consent-based attribution and editing of published articles."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import models
from .auth import require_user, require_write
from .database import get_db
from .schemas import Username

router = APIRouter(prefix="/api/v1/coauthors", tags=["coauthors"])
MAX_COAUTHORS = 5


class Invite(BaseModel):
    username: Username


class Decision(BaseModel):
    action: Literal["accept", "decline"]


def locked_post(db: Session, post_id: int, *, allow_leave=False):
    permitted = (
        (models.Post.status == "published") & models.Post.is_hidden.is_(False)
    ) | models.Post.status.in_(["draft", "revision"])
    if allow_leave:
        permitted = permitted | models.Post.status.in_(["review", "blocked"])
    post = db.scalar(
        select(models.Post).where(models.Post.id == post_id, permitted).with_for_update()
    )
    if post is None:
        raise HTTPException(404, "Публикация не найдена")
    return post


def invite_users(db: Session, post: models.Post, names: list[str]):
    """Caller holds the post lock (or is creating the post in this transaction)."""
    if len(set(names)) != len(names):
        raise HTTPException(422, "Соавторы повторяются")
    existing = db.scalars(
        select(models.PostCoauthor).where(models.PostCoauthor.post_id == post.id)
    ).all()
    known = {row.user_id for row in existing}
    new = []
    for name in names:
        user = db.scalar(
            select(models.User).where(models.User.username == name, models.User.is_active.is_(True))
        )
        if not user:
            raise HTTPException(404, f"Пользователь {name} не найден")
        if user.id == post.author_id:
            raise HTTPException(422, "Нельзя пригласить основного автора")
        if user.id not in known:
            new.append(models.PostCoauthor(post_id=post.id, user_id=user.id))
            known.add(user.id)
    if len(known) > MAX_COAUTHORS:
        raise HTTPException(422, "Не более пяти соавторов")
    db.add_all(new)
    db.flush()


@router.get("/me")
def my_invitations(user: models.User = Depends(require_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(models.PostCoauthor, models.Post.title, models.User.username, models.Post.status)
        .join(models.Post, models.Post.id == models.PostCoauthor.post_id)
        .join(models.User, models.User.id == models.Post.author_id)
        .where(
            models.PostCoauthor.user_id == user.id,
            ((models.Post.status == "published") & models.Post.is_hidden.is_(False))
            | models.Post.status.in_(["draft", "revision"])
            | (
                models.Post.status.in_(["review", "blocked"])
                & (models.PostCoauthor.status == "accepted")
            ),
        )
        .order_by(models.PostCoauthor.created_at.desc())
    ).all()
    return [
        {
            "post_id": row.post_id,
            "title": title,
            "owner": owner,
            "status": row.status,
            "post_status": post_status,
        }
        for row, title, owner, post_status in rows
    ]


@router.get("/posts/{post_id}")
def members(post_id: int, user: models.User = Depends(require_user), db: Session = Depends(get_db)):
    post = db.get(models.Post, post_id)
    if (
        post is None
        or post.status not in ("draft", "revision", "published")
        or (post.status == "published" and post.is_hidden)
    ):
        raise HTTPException(404, "Публикация не найдена")
    if post.author_id != user.id:
        raise HTTPException(403, "Только основной автор управляет приглашениями")
    rows = db.execute(
        select(models.PostCoauthor, models.User.username)
        .join(models.User, models.User.id == models.PostCoauthor.user_id)
        .where(models.PostCoauthor.post_id == post_id)
        .order_by(models.PostCoauthor.user_id)
    ).all()
    return [{"user_id": row.user_id, "username": name, "status": row.status} for row, name in rows]


@router.post("/posts/{post_id}", status_code=201)
def invite(
    post_id: int,
    data: Invite,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    post = locked_post(db, post_id)
    if post.author_id != user.id:
        raise HTTPException(403, "Только основной автор может приглашать")
    invite_users(db, post, [data.username])
    db.commit()
    return {"ok": True}


@router.put("/posts/{post_id}/decision")
def decide(
    post_id: int,
    data: Decision,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    locked_post(db, post_id, allow_leave=data.action == "decline")
    row = db.get(models.PostCoauthor, (post_id, user.id))
    if not row:
        raise HTTPException(404, "Приглашение не найдено")
    if data.action == "accept":
        row.status = "accepted"
    else:
        db.delete(row)  # decline or leave an accepted collaboration
    db.commit()
    return {"ok": True}


@router.delete("/posts/{post_id}/{user_id}")
def remove(
    post_id: int,
    user_id: int,
    user: models.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    post = locked_post(db, post_id)
    if post.author_id != user.id:
        raise HTTPException(403, "Только основной автор управляет приглашениями")
    row = db.get(models.PostCoauthor, (post_id, user_id))
    if row:
        db.delete(row)
    db.commit()
    return {"ok": True}
