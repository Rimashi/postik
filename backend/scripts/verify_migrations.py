"""Проверка: воспроизводимая миграция чистой и заполненной БД PostgreSQL.

НИКОГДА не запускается против рабочей БД: разрешены только *_test на 5434.
Данные test-db намеренно уничтожаются перед выполнением.
"""

import os
from pathlib import Path
import subprocess
import sys
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
url = os.getenv("POSTIK_TEST_DATABASE_URL", "")
if not url:
    raise SystemExit("POSTIK_TEST_DATABASE_URL is required (test database only)")
parsed = make_url(url)
if (
    not (parsed.database or "").endswith("_test")
    or parsed.port != 5434
    or parsed.host not in ("127.0.0.1", "localhost")
):
    raise SystemExit("Refusing to reset non-test database: required *\u005ftest on localhost:5434")

env = {**os.environ, "DATABASE_URL": url}


def alembic(*args):
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", str(ROOT / "alembic.ini"), *args],
        cwd=ROOT,
        env=env,
        check=True,
    )


engine = create_engine(url)
with engine.begin() as conn:
    # ИЗОЛИРОВАННАЯ test_db — только она сбрасывается полностью.
    conn.execute(text("DROP SCHEMA public CASCADE"))
    conn.execute(text("CREATE SCHEMA public"))

alembic("upgrade", "0001_initial")
with engine.begin() as conn:
    uid = conn.execute(
        text("""INSERT INTO users (username,email,password_hash)
        VALUES ('UPPERCASE','before@example.invalid','!test') RETURNING id""")
    ).scalar_one()
    conn.execute(
        text("""INSERT INTO posts(author_id,title,content_md) VALUES
        (:uid,'Статья до миграций','Сохранённые данные')"""),
        {"uid": uid},
    )
alembic("upgrade", "0002_auth_sessions")
alembic("upgrade", "head")
with engine.connect() as conn:
    row = conn.execute(text("SELECT username FROM users WHERE id=:id"), {"id": uid}).scalar_one()
    view = conn.execute(text("SELECT views_count FROM posts")).scalar_one()
    tables = {
        r[0]
        for r in conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public'"))
    }
    assert row == "uppercase", f"Username normalization failed: {row}"
    assert view == 0, f"View counter must default to zero: {view}"
    assert "auth_sessions" in tables and "admin_audit" in tables and len(tables) >= 8
    assert conn.execute(text("SELECT is_hidden FROM posts")).scalar_one() is False
    assert "post_coauthors" in tables and "user_warnings" in tables
    assert conn.execute(text("SELECT status FROM posts")).scalar_one() == "published"
    assert conn.execute(text("SELECT edit_revision FROM posts")).scalar_one() == 1
    assert conn.execute(text("SELECT content_md FROM posts")).scalar_one() == "Сохранённые данные"
    # Проверяем CHECK, который в SQLite быстрых тестов отсутствует.
    try:
        with engine.begin() as writable:
            writable.execute(
                text(
                    "INSERT INTO users(username,email,password_hash) VALUES ('BAD_NAME','bad@example.invalid','!test')"
                )
            )
    except Exception:
        pass  # ожидаем отказ PostgreSQL
    else:
        raise AssertionError("PostgreSQL lowercase username CHECK was not enforced")
print("OK: clean install + sequential upgrades with existing data + PG CHECK + preserved records")
alembic("check")
engine.dispose()

# Дополнительная интеграция именно с PostgreSQL, не с SQLite:
# после upgrade head исполняем настоящие FastAPI маршруты поверх test-db.
os.environ["DATABASE_URL"] = url
os.environ["JWT_SECRET"] = "isolated-pg-test-secret-not-used-outside-tests-0001"
os.environ["ALLOWED_ORIGINS"] = "http://testserver"


def load_isolated_test_app():
    # Импортируем приложение только ПОСЛЕ задания переменных тестового окружения.
    # Это важно: settings читает DATABASE_URL и JWT_SECRET при импорте.
    from app.main import app

    return app


with create_engine(url).begin() as conn:
    conn.execute(text("INSERT INTO topics(name,slug) VALUES('Технологии', 'technology')"))
with TestClient(load_isolated_test_app(), base_url="http://testserver") as client:
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/v1/posts/count").json()["count"] == 1
    assert client.get("/api/v1/posts/1").json()["views_count"] == 1
    registered = client.post(
        "/api/v1/auth/register",
        json={
            "username": "PG_Student",
            "email": "pg@example.com",
            "password": "secure_password_123",
        },
    )
    assert registered.status_code == 201, registered.text
    assert registered.json()["username"] == "pg_student"
    csrf = client.cookies.get("postik_csrf")
    created = client.post(
        "/api/v1/posts",
        headers={"X-CSRF-Token": csrf},
        json={
            "title": "Новая статья PostgreSQL",
            "content_md": "# Тест",
            "topic_ids": [1],
            "tag_names": ["Linux"],
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["author_username"] == "pg_student"
    assert client.get("/api/v1/posts/count").json()["count"] == 2
    assert client.get("/api/v1/admin/overview").status_code == 403
    with create_engine(url).begin() as conn:
        conn.execute(text("UPDATE users SET role='admin' WHERE username='pg_student'"))
    headers = {"X-CSRF-Token": csrf}
    topic = client.post(
        "/api/v1/admin/taxonomy/topics", json={"name": "О Постике"}, headers=headers
    )
    assert topic.status_code == 201, topic.text
    assert client.get("/api/v1/admin/taxonomy/topics").status_code == 200
    post_id = created.json()["id"]
    comments_url = f"/api/v1/posts/{post_id}/comments"
    comment = client.post(comments_url, json={"text": "PG comment"}, headers=headers)
    assert comment.status_code == 201, comment.text
    reply = client.post(
        comments_url, json={"text": "PG reply", "parent_id": comment.json()["id"]}, headers=headers
    )
    assert reply.status_code == 201, reply.text
    assert len(client.get(comments_url).json()) == 2
    assert client.get(f"/api/v1/posts/{post_id}").json()["comments_count"] == 2
    # Real PostgreSQL checks for the additive social migration and independent sessions.
    assert client.put(
        f"/api/v1/social/posts/{post_id}/vote", json={"value": 1}, headers=headers
    ).json() == {"value": 1, "score": 1}
    assert (
        client.put(
            f"/api/v1/social/posts/{post_id}/vote", json={"value": 1}, headers=headers
        ).json()["score"]
        == 1
    )
    assert (
        client.put(
            f"/api/v1/social/comments/{comment.json()['id']}/vote",
            json={"value": -1},
            headers=headers,
        ).json()["score"]
        == -1
    )
    assert (
        client.put(
            f"/api/v1/social/bookmarks/{post_id}", json={"enabled": True}, headers=headers
        ).status_code
        == 200
    )
    assert (
        client.put(
            "/api/v1/social/interests/1", json={"enabled": True}, headers=headers
        ).status_code
        == 200
    )
    author_id = registered.json()["id"]
    with TestClient(load_isolated_test_app(), base_url="http://testserver") as reader:
        assert (
            reader.post(
                "/api/v1/auth/register",
                json={
                    "username": "pg_reader",
                    "email": "pg_reader@example.com",
                    "password": "secure_password_123",
                },
            ).status_code
            == 201
        )
        reader_headers = {"X-CSRF-Token": reader.cookies.get("postik_csrf")}
        assert (
            reader.put(
                f"/api/v1/social/follows/{author_id}",
                json={"enabled": True},
                headers=reader_headers,
            ).status_code
            == 200
        )
        assert reader.get("/api/v1/posts?collection=following").json()[0]["id"] == post_id
        assert reader.get(f"/api/v1/posts/{post_id}").json()["score"] == 1
        assert reader.get(comments_url).json()[0]["score"] == -1
        assert reader.get("/api/v1/social/me").json()["saved"] == []
        invitation = f"/api/v1/coauthors/posts/{post_id}"
        assert (
            client.post(invitation, json={"username": "pg_reader"}, headers=headers).status_code
            == 201
        )
        assert reader.get("/api/v1/coauthors/me").json()[0]["status"] == "pending"
        assert (
            reader.put(
                f"{invitation}/decision", json={"action": "accept"}, headers=reader_headers
            ).status_code
            == 200
        )
        assert (
            reader.get(f"/api/v1/posts/{post_id}").json()["coauthors"][0]["username"] == "pg_reader"
        )
        edited = reader.patch(
            f"/api/v1/posts/{post_id}",
            json={"content_md": "PG shared edit", "edit_revision": 1},
            headers=reader_headers,
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["edit_revision"] == 2
        assert (
            client.patch(
                f"/api/v1/posts/{post_id}",
                json={"content_md": "stale", "edit_revision": 1},
                headers=headers,
            ).status_code
            == 409
        )

    # Verify the draft migration, constraints and publication identity on actual PostgreSQL.
    work_data = {
        "client_draft_id": "pg-draft-0008-check",
        "title": "PG private draft",
        "content_md": "Draft body",
        "format": "article",
        "topic_ids": [1],
        "tag_names": ["PGDraft"],
    }
    draft_response = client.post("/api/v1/work", json=work_data, headers=headers)
    assert draft_response.status_code == 201, draft_response.text
    draft = draft_response.json()
    draft_id = draft["id"]
    assert draft["status"] == "draft" and draft["published_at"] is None
    assert client.get(f"/api/v1/posts/{draft_id}").status_code == 404
    assert client.get(f"/api/v1/admin/posts/{draft_id}").status_code == 404
    with engine.begin() as conn:
        assert (
            conn.execute(
                text("SELECT status FROM posts WHERE id=:id"), {"id": draft_id}
            ).scalar_one()
            == "draft"
        )
    assert client.delete(f"/api/v1/work/{draft_id}?revision=1", headers=headers).status_code == 204

    hidden = client.patch(
        f"/api/v1/admin/posts/{post_id}",
        json={"is_hidden": True, "reason": "Integration test"},
        headers=headers,
    )
    assert hidden.status_code == 200, hidden.text
    assert client.get(f"/api/v1/posts/{post_id}").status_code == 404
    assert client.get(comments_url).status_code == 404
    assert client.get("/api/v1/admin/audit").json()[0]["action"] == "hide"
    assert client.get("/api/v1/posts/count").json()["count"] == 1
print("OK: HTTP auth + PostgreSQL ORM + article + view counter")
