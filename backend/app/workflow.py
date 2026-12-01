"""Author workspaces; private by default, with explicit versioned publication."""

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import null, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import models as m
from .auth import require_user, require_write
from .coauthors import invite_users
from .database import get_db
from .schemas import Username

router = APIRouter(prefix="/api/v1/work", tags=["author workspace"])
EDITABLE = ("draft", "revision")


def participant(post, user, db):
    if post.author_id == user.id:
        return True
    member = db.get(m.PostCoauthor, (post.id, user.id))
    return bool(member and member.status == "accepted")


def work_post(db, post_id, user, *, lock=False):
    stmt = select(m.Post).where(m.Post.id == post_id)
    if lock:
        stmt = stmt.with_for_update()
    post = db.scalar(stmt)
    if post is None or not participant(post, user, db):
        raise HTTPException(404, "Материал не найден")
    return post


def private_output(post, user):
    from .main import post_output

    data = post_output(post).model_dump(mode="json")
    data.update(
        status=post.status,
        moderation_reason=post.moderation_reason,
        is_owner=post.author_id == user.id,
        updated_at=post.updated_at,
        tag_names=post.draft_tags if post.draft_tags is not None else data["tag_names"],
    )
    return data


class WorkData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="", max_length=200)
    summary: str | None = Field(default=None, max_length=500)
    content_md: str = Field(default="", max_length=500000)
    format: Literal["article", "post", "blog"] = "article"
    cover_url: str | None = Field(default=None, max_length=2048)
    topic_ids: list[int] = Field(default_factory=list, max_length=3)
    tag_names: list[str] = Field(default_factory=list, max_length=5)
    parent_id: int | None = None
    coauthor_names: list[Username] = Field(default_factory=list, max_length=5)


class NewWork(WorkData):
    client_draft_id: str = Field(min_length=12, max_length=80, pattern=r"^[a-zA-Z0-9_-]+$")


class EditWork(WorkData):
    edit_revision: int = Field(ge=1)


class Revision(BaseModel):
    edit_revision: int = Field(ge=1)


def apply_data(db, post, data, user):
    from .main import checked_topics

    if data.parent_id is not None and (
        data.parent_id == post.id
        or db.scalar(
            select(m.Post.id).where(m.Post.id == data.parent_id, m.Post.is_hidden.is_(False))
        )
        is None
    ):
        raise HTTPException(422, "Исходная публикация недоступна")
    if any(not t.strip() or len(t) > 80 for t in data.tag_names):
        raise HTTPException(422, "Некорректный тег")
    post.topics = checked_topics(db, data.topic_ids)
    post.title, post.summary, post.content_md = data.title, data.summary, data.content_md
    post.format, post.cover_url, post.parent_id = data.format, data.cover_url, data.parent_id
    post.draft_tags = data.tag_names
    invite_users(db, post, data.coauthor_names)


def check_revision(post, revision):
    if post.edit_revision != revision:
        raise HTTPException(
            409, "Материал изменился. Локальная копия сохранена; откройте свежую версию отдельно"
        )


@router.get("")
def list_work(
    response: Response, user: m.User = Depends(require_user), db: Session = Depends(get_db)
):
    response.headers["Cache-Control"] = "private, no-store"
    stmt = (
        select(m.Post)
        .where(
            m.Post.status != "published",
            (m.Post.author_id == user.id)
            | m.Post.coauthors.any(
                (m.PostCoauthor.user_id == user.id) & (m.PostCoauthor.status == "accepted")
            ),
        )
        .order_by(m.Post.updated_at.desc())
        .limit(100)
    )
    return [private_output(post, user) for post in db.scalars(stmt)]


@router.post("", status_code=201)
def create_work(
    data: NewWork,
    response: Response,
    user: m.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store"
    key = f"{user.id}-{data.client_draft_id}"
    # Scope idempotency key to the account; reject if its previous creation is already published.
    if len(key) > 80:
        raise HTTPException(422, "Слишком длинный идентификатор")
    old = db.scalar(select(m.Post).where(m.Post.client_draft_id == key))
    if old:
        # A lost response can be recovered only for the identical snapshot.
        # Do not claim that a later offline edit was saved if the earlier request won.
        old_names = {c.user.username for c in old.coauthors}
        matches = (
            old.title == data.title
            and old.summary == data.summary
            and old.content_md == data.content_md
            and old.format == data.format
            and old.cover_url == data.cover_url
            and old.parent_id == data.parent_id
            and {t.id for t in old.topics} == set(data.topic_ids)
            and (old.draft_tags or []) == data.tag_names
            and set(data.coauthor_names) <= old_names
        )
        if old.status != "draft" or old.edit_revision != 1 or not matches:
            raise HTTPException(409, "Черновик уже существует; откройте его в списке")
        return private_output(old, user)
    post = m.Post(
        author_id=user.id,
        title="",
        content_md="",
        status="draft",
        is_hidden=True,
        published_at=null(),
        client_draft_id=key,
    )
    db.add(post)
    try:
        db.flush()
        apply_data(db, post, data, user)
        db.flush()
        result = private_output(post, user)
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Черновик уже создан или данные конфликтуют") from None


@router.get("/warnings")
def own_warnings(
    response: Response, user: m.User = Depends(require_user), db: Session = Depends(get_db)
):
    response.headers["Cache-Control"] = "private, no-store"
    from .admin import warning_output

    return [
        warning_output(w)
        for w in db.scalars(
            select(m.UserWarning)
            .where(m.UserWarning.user_id == user.id)
            .order_by(m.UserWarning.id.desc())
            .limit(100)
        )
    ]


@router.get("/{post_id}")
def get_work(
    post_id: int,
    response: Response,
    user: m.User = Depends(require_user),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store"
    return private_output(work_post(db, post_id, user), user)


@router.put("/{post_id}")
def save_work(
    post_id: int,
    data: EditWork,
    response: Response,
    user: m.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store"
    post = work_post(db, post_id, user, lock=True)
    if post.status not in EDITABLE:
        raise HTTPException(409, "Материал недоступен для редактирования")
    check_revision(post, data.edit_revision)
    if post.author_id == user.id:
        if not {"title", "content_md", "format", "topic_ids", "tag_names"} <= data.model_fields_set:
            raise HTTPException(422, "Передайте полную версию черновика")
        apply_data(db, post, data, user)
    else:
        # Coauthors send a text-only snapshot, not owner-controlled metadata.
        if (
            data.model_fields_set - {"content_md", "edit_revision"}
            or "content_md" not in data.model_fields_set
        ):
            raise HTTPException(403, "Соавтор может изменять только текст")
        post.content_md = data.content_md
    post.edit_revision += 1
    db.flush()
    result = private_output(post, user)
    db.commit()
    return result


@router.post("/{post_id}/publish")
def publish_work(
    post_id: int,
    data: Revision,
    response: Response,
    user: m.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    from .main import checked_tags, checked_topics, post_output

    response.headers["Cache-Control"] = "private, no-store"
    post = work_post(db, post_id, user, lock=True)
    if post.author_id != user.id:
        raise HTTPException(403, "Публикует только основной автор")
    if post.status not in EDITABLE:
        raise HTTPException(409, "Материал нельзя опубликовать")
    check_revision(post, data.edit_revision)
    if len(post.title.strip()) < 3 or not post.content_md.strip() or not post.topics:
        raise HTTPException(422, "Добавьте заголовок, текст и тему")
    checked_topics(db, [t.id for t in post.topics])
    if (
        post.parent_id is not None
        and db.scalar(
            select(m.Post.id).where(m.Post.id == post.parent_id, m.Post.is_hidden.is_(False))
        )
        is None
    ):
        raise HTTPException(422, "Исходная публикация недоступна")
    post.tags = checked_tags(
        db, post.draft_tags if post.draft_tags is not None else [t.name for t in post.tags], user
    )
    post.draft_tags = None
    post.edit_revision += 1
    if post.status == "revision":
        post.status = "review"
        db.commit()
        return {"status": "review", "id": post.id}
    post.status, post.is_hidden = "published", False
    post.published_at = datetime.now(timezone.utc)
    db.flush()
    result = post_output(post).model_dump(mode="json")
    db.commit()
    return {"status": "published", "id": post.id, "post": result}


@router.delete("/{post_id}", status_code=204)
def delete_work(
    post_id: int,
    revision: int,
    user: m.User = Depends(require_write),
    db: Session = Depends(get_db),
):
    post = work_post(db, post_id, user, lock=True)
    if post.author_id != user.id or post.status != "draft":
        raise HTTPException(403, "Удалить можно только собственный черновик")
    check_revision(post, revision)
    db.delete(post)
    db.commit()
