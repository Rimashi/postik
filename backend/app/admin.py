"""Admin-only API. Mutations and audit entries commit in the same transaction."""

import json
import re
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from unidecode import unidecode

from . import models as m
from .auth import require_user, require_write
from .database import get_db

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])


def admin_read(user: m.User = Depends(require_user)):
    if user.role != "admin":
        raise HTTPException(403, "Требуются права администратора")
    return user


def admin_write(user: m.User = Depends(require_write), db: Session = Depends(get_db)):
    if user.role != "admin":
        raise HTTPException(403, "Требуются права администратора")
    # Serialize administrative mutations and recheck privileges after obtaining the lock.
    # PostgreSQL locks all active admin rows in a consistent order.
    admins = db.scalars(
        select(m.User)
        .where(m.User.role == "admin", m.User.is_active.is_(True))
        .order_by(m.User.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    if not any(a.id == user.id for a in admins):
        raise HTTPException(403, "Требуются права администратора")
    return user


def audit(db, actor, action, kind, target_id, details):
    db.add(
        m.AdminAudit(
            actor=actor.username if isinstance(actor, m.User) else actor,
            actor_id=actor.id if isinstance(actor, m.User) else None,
            action=action,
            target_type=kind,
            target_id=target_id,
            details=json.dumps(details, ensure_ascii=False, sort_keys=True),
        )
    )


def commit(db):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            409, "Конфликт данных: имя или идентификатор уже используется"
        ) from None


def find(db, model, item_id):
    item = db.get(model, item_id)
    if item is None:
        raise HTTPException(404, "Запись не найдена")
    return item


def slugify(name):
    slug = re.sub(r"[^a-z0-9]+", "-", unidecode(name).lower()).strip("-")
    if not slug or len(slug) > 100:
        raise HTTPException(422, "Не удалось получить корректный slug")
    return slug


class Name(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80)


class TaxonomyPatch(Name):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    enabled: bool | None = None


class UserPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "admin"] | None = None
    is_active: bool | None = None


class PostPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    is_hidden: bool
    reason: str = Field(min_length=1, max_length=300)


class MergeTag(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_id: int = Field(gt=0)


def ensure_tag_name(db, name, slug, item_id=None):
    stmt = select(m.Tag.id).where((m.Tag.slug == slug) | (func.lower(m.Tag.name) == name.lower()))
    if item_id is not None:
        stmt = stmt.where(m.Tag.id != item_id)
    if db.scalar(stmt) is not None:
        raise HTTPException(409, "Тег уже существует; используйте объединение")


def tax_output(item, count=0):
    return {
        "id": item.id,
        "name": item.name,
        "slug": item.slug,
        "enabled": item.is_active if isinstance(item, m.Topic) else not item.is_blocked,
        "posts_count": count,
    }


def user_output(user):
    return {
        "id": user.id,
        "username": user.username,
        "role": user.role,
        "is_active": user.is_active,
        "created_at": user.created_at,
    }


def post_output(post, username):
    return {
        "id": post.id,
        "title": post.title,
        "author": username,
        "is_hidden": post.is_hidden,
        "status": post.status,
        "moderation_reason": post.moderation_reason,
        "views_count": post.views_count,
    }


def taxonomy(kind):
    if kind == "topics":
        return m.Topic, m.post_topics, m.post_topics.c.topic_id
    return m.Tag, m.post_tags, m.post_tags.c.tag_id


@router.get("/overview")
def overview(_=Depends(admin_read), db: Session = Depends(get_db)):
    return {
        "users": db.scalar(select(func.count(m.User.id))),
        "posts": db.scalar(select(func.count(m.Post.id)).where(m.Post.status != "draft")),
        "topics": db.scalar(select(func.count(m.Topic.id))),
        "tags": db.scalar(select(func.count(m.Tag.id))),
        "hidden_posts": db.scalar(
            select(func.count(m.Post.id)).where(
                m.Post.status.in_(["blocked", "review", "revision"])
            )
        ),
        "audit": db.scalar(select(func.count(m.AdminAudit.id))),
    }


@router.get("/taxonomy/{kind}")
def list_taxonomy(
    kind: Literal["topics", "tags"],
    _=Depends(admin_read),
    db: Session = Depends(get_db),
    q: str = Query("", max_length=100),
    offset: int = Query(0, ge=0),
):
    model, link, column = taxonomy(kind)
    rows = db.execute(
        select(model, func.count(link.c.post_id))
        .outerjoin(link, column == model.id)
        .where(model.name.icontains(q, autoescape=True))
        .group_by(model.id)
        .order_by(model.name, model.id)
        .offset(offset)
        .limit(50)
    ).all()
    return [tax_output(item, count) for item, count in rows]


@router.post("/taxonomy/{kind}", status_code=201)
def create_taxonomy(
    kind: Literal["topics", "tags"],
    data: Name,
    user=Depends(admin_write),
    db: Session = Depends(get_db),
):
    model, _, _ = taxonomy(kind)
    item = model(name=data.name, slug=slugify(data.name))
    if kind == "tags":
        ensure_tag_name(db, item.name, item.slug)
        item.created_by_id = user.id
    db.add(item)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Тема или тег уже существует") from None
    audit(db, user, "create", kind, item.id, tax_output(item))
    commit(db)
    return tax_output(item)


@router.patch("/taxonomy/{kind}/{item_id}")
def patch_taxonomy(
    kind: Literal["topics", "tags"],
    item_id: int,
    data: TaxonomyPatch,
    user=Depends(admin_write),
    db: Session = Depends(get_db),
):
    model, _, _ = taxonomy(kind)
    item = find(db, model, item_id)
    before = tax_output(item)
    if data.name is not None:
        item.name = data.name
        # Keep topic slugs stable; tags are resolved by normalized name/slug on publication.
        if kind == "tags":
            slug = slugify(data.name)
            ensure_tag_name(db, data.name, slug, item.id)
            item.slug = slug
    if data.enabled is not None:
        if kind == "topics":
            item.is_active = data.enabled
        else:
            item.is_blocked = not data.enabled
    after = tax_output(item)
    if before != after:
        audit(db, user, "update", kind, item.id, {"before": before, "after": after})
    commit(db)
    return after


@router.delete("/taxonomy/{kind}/{item_id}", status_code=204)
def delete_taxonomy(
    kind: Literal["topics", "tags"],
    item_id: int,
    user=Depends(admin_write),
    db: Session = Depends(get_db),
):
    model, link, column = taxonomy(kind)
    item = find(db, model, item_id)
    if db.scalar(select(func.count()).select_from(link).where(column == item_id)):
        raise HTTPException(409, "Запись используется в публикациях. Отключите её вместо удаления")
    # Direct DELETE respects the FK even if a concurrent publication attaches the tag/topic.
    try:
        db.execute(delete(model).where(model.id == item_id))
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Запись используется в публикациях") from None
    audit(db, user, "delete", kind, item_id, {"name": item.name})
    commit(db)


@router.post("/tags/{item_id}/merge")
def merge_tag(
    item_id: int, data: MergeTag, user=Depends(admin_write), db: Session = Depends(get_db)
):
    if item_id == data.target_id:
        raise HTTPException(422, "Выберите другой тег")
    source = find(db, m.Tag, item_id)
    target = find(db, m.Tag, data.target_id)
    if target.is_blocked:
        raise HTTPException(409, "Целевой тег заблокирован")
    # Keep the source as a blocked alias so its old name cannot be recreated silently.
    posts = list(source.posts)
    for post in posts:
        if target not in post.tags:
            post.tags.append(target)
        post.tags.remove(source)
    source.is_blocked = True
    audit(
        db,
        user,
        "merge",
        "tags",
        item_id,
        {"source": source.name, "target_id": target.id, "target": target.name, "posts": len(posts)},
    )
    commit(db)
    return {"moved_posts": len(posts)}


@router.get("/users")
def users(
    _=Depends(admin_read),
    db: Session = Depends(get_db),
    q: str = Query("", max_length=100),
    offset: int = Query(0, ge=0),
):
    return [
        {**user_output(u), "warnings_count": warning_count(db, u.id)}
        for u in db.scalars(
            select(m.User)
            .where(m.User.username.icontains(q, autoescape=True))
            .order_by(m.User.id.desc())
            .offset(offset)
            .limit(50)
        )
    ]


@router.patch("/users/{item_id}")
def patch_user(
    item_id: int, data: UserPatch, user=Depends(admin_write), db: Session = Depends(get_db)
):
    target = find(db, m.User, item_id)
    if target.id == user.id:
        raise HTTPException(409, "Нельзя изменить собственную роль или заблокировать себя")
    before = {"role": target.role, "is_active": target.is_active}
    if data.role is not None:
        target.role = data.role
    if data.is_active is not None:
        if data.is_active and warning_count(db, target.id) >= 5:
            raise HTTPException(409, "Сначала отмените лишние предупреждения")
        target.is_active = data.is_active
    after = {"role": target.role, "is_active": target.is_active}
    if before != after:
        if not target.is_active or before["role"] != after["role"]:
            db.execute(
                update(m.AuthSession)
                .where(m.AuthSession.user_id == target.id, m.AuthSession.revoked_at.is_(None))
                .values(revoked_at=datetime.now(timezone.utc))
            )
        audit(
            db,
            user,
            "update",
            "users",
            item_id,
            {"username": target.username, "before": before, "after": after},
        )
    commit(db)
    return user_output(target)


@router.get("/posts")
def posts(
    _=Depends(admin_read),
    db: Session = Depends(get_db),
    q: str = Query("", max_length=100),
    offset: int = Query(0, ge=0),
):
    rows = db.execute(
        select(m.Post, m.User.username)
        .join(m.User, m.User.id == m.Post.author_id)
        .where(m.Post.status != "draft", m.Post.title.icontains(q, autoescape=True))
        .order_by(m.Post.id.desc())
        .offset(offset)
        .limit(50)
    )
    return [post_output(p, username) for p, username in rows]


@router.get("/posts/{item_id}")
def inspect_post(item_id: int, _=Depends(admin_read), db: Session = Depends(get_db)):
    post = find(db, m.Post, item_id)
    if post.status == "draft":
        raise HTTPException(404, "Материал не найден")
    return {
        **post_output(post, post.author.username),
        "summary": post.summary,
        "content_md": post.content_md,
        "topics": [t.name for t in post.topics],
        "tags": [t.name for t in post.tags],
        "participants": [{"id": post.author.id, "username": post.author.username}]
        + [
            {"id": c.user_id, "username": c.user.username}
            for c in post.coauthors
            if c.status == "accepted"
        ],
    }


@router.patch("/posts/{item_id}")
def patch_post(
    item_id: int, data: PostPatch, user=Depends(admin_write), db: Session = Depends(get_db)
):
    post = moderation_post(db, item_id)
    if post.status not in ("published", "blocked"):
        raise HTTPException(409, "Используйте действия модерации")
    if post.is_hidden != data.is_hidden:
        post.is_hidden = data.is_hidden
        post.status = "blocked" if data.is_hidden else "published"
        if not data.is_hidden and post.published_at is None:
            post.published_at = datetime.now(timezone.utc)
        post.moderation_reason = data.reason if data.is_hidden else None
        post.edit_revision += 1
        audit(
            db,
            user,
            "hide" if data.is_hidden else "restore",
            "posts",
            item_id,
            {"reason": data.reason},
        )
    commit(db)
    return post_output(post, post.author.username)


@router.get("/audit")
def audit_log(_=Depends(admin_read), db: Session = Depends(get_db), offset: int = Query(0, ge=0)):
    return [
        {
            "id": row.id,
            "actor": row.actor,
            "actor_id": row.actor_id,
            "action": row.action,
            "target_type": row.target_type,
            "target_id": row.target_id,
            "details": json.loads(row.details),
            "created_at": row.created_at,
        }
        for row in db.scalars(
            select(m.AdminAudit).order_by(m.AdminAudit.id.desc()).offset(offset).limit(50)
        )
    ]


class ModerationAction(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Literal["revision", "blocked", "approve"]
    reason: str = Field(min_length=1, max_length=300)
    warn_user_ids: list[int] = Field(default_factory=list, max_length=6)


def moderation_post(db, item_id):
    post = db.scalar(select(m.Post).where(m.Post.id == item_id).with_for_update())
    if post is None or post.status == "draft":
        raise HTTPException(404, "Материал не найден")
    return post


def warning_count(db, user_id):
    return db.scalar(
        select(func.count(m.UserWarning.id)).where(
            m.UserWarning.user_id == user_id, m.UserWarning.revoked_at.is_(None)
        )
    )


def warning_output(w):
    return {
        "id": w.id,
        "post_id": w.post_id,
        "user_id": w.user_id,
        "moderator_id": w.moderator_id,
        "reason": w.reason,
        "created_at": w.created_at,
        "revoked_at": w.revoked_at,
    }


@router.post("/posts/{item_id}/moderate")
def moderate(
    item_id: int, data: ModerationAction, user=Depends(admin_write), db: Session = Depends(get_db)
):
    post = moderation_post(db, item_id)
    transitions = {
        "published": {"revision", "blocked"},
        "review": {"revision", "blocked", "approve"},
        "blocked": {"revision", "approve"},
        "revision": {"blocked"},
    }
    if data.action not in transitions.get(post.status, set()):
        raise HTTPException(409, "Недопустимый переход статуса")
    if data.warn_user_ids and data.action != "blocked":
        raise HTTPException(422, "Предупреждения выдаются только при блокировке материала")
    if len(set(data.warn_user_ids)) != len(data.warn_user_ids):
        raise HTTPException(422, "Пользователи повторяются")
    eligible = {post.author_id, *(c.user_id for c in post.coauthors if c.status == "accepted")}
    if not set(data.warn_user_ids) <= eligible or user.id in data.warn_user_ids:
        raise HTTPException(422, "Выберите ответственных авторов, кроме себя")
    previous = post.status
    post.status = "published" if data.action == "approve" else data.action
    post.is_hidden = post.status != "published"
    post.moderation_reason = data.reason if post.is_hidden else None
    if not post.is_hidden and post.published_at is None:
        post.published_at = datetime.now(timezone.utc)
    post.edit_revision += 1
    audit(
        db,
        user,
        "moderate",
        "posts",
        post.id,
        {"before": previous, "after": post.status, "reason": data.reason},
    )
    for uid in sorted(data.warn_user_ids):
        target = db.scalar(select(m.User).where(m.User.id == uid).with_for_update())
        # Protect the administrators; manual role changes remain available.
        if target is None or target.role == "admin":
            raise HTTPException(422, "Предупреждения администраторам недоступны")
        # Repeated moderation of the same incident cannot inflate the warning counter.
        existing = db.scalar(
            select(m.UserWarning.id).where(
                m.UserWarning.user_id == uid,
                m.UserWarning.post_id == post.id,
                m.UserWarning.revoked_at.is_(None),
            )
        )
        if existing:
            continue
        warning = m.UserWarning(
            user_id=uid, post_id=post.id, moderator_id=user.id, reason=data.reason
        )
        db.add(warning)
        db.flush()
        audit(
            db,
            user,
            "warn",
            "users",
            uid,
            {"post_id": post.id, "warning_id": warning.id, "reason": data.reason},
        )
        if warning_count(db, uid) >= 5 and target.is_active:
            target.is_active = False
            db.execute(
                update(m.AuthSession)
                .where(m.AuthSession.user_id == uid, m.AuthSession.revoked_at.is_(None))
                .values(revoked_at=datetime.now(timezone.utc))
            )
            audit(db, user, "auto_ban", "users", uid, {"warnings": warning_count(db, uid)})
    commit(db)
    return post_output(post, post.author.username)


@router.get("/users/{item_id}/warnings")
def warnings(item_id: int, _=Depends(admin_read), db: Session = Depends(get_db)):
    find(db, m.User, item_id)
    return [
        warning_output(w)
        for w in db.scalars(
            select(m.UserWarning)
            .where(m.UserWarning.user_id == item_id)
            .order_by(m.UserWarning.id.desc())
            .limit(100)
        )
    ]


@router.post("/warnings/{warning_id}/revoke")
def revoke_warning(
    warning_id: int, data: Name, user=Depends(admin_write), db: Session = Depends(get_db)
):
    warning = find(db, m.UserWarning, warning_id)
    if warning.revoked_at is None:
        warning.revoked_at = datetime.now(timezone.utc)
        audit(
            db,
            user,
            "revoke_warning",
            "users",
            warning.user_id,
            {"warning_id": warning.id, "reason": data.name},
        )
    commit(db)
    return warning_output(warning)
