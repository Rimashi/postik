from app import models
from app.database import get_db
from app.main import app
from .conftest import csrf_headers
from .test_api import make_post


def promote(username="tester_01"):
    from sqlalchemy import select

    with next(app.dependency_overrides[get_db]()) as db:
        user = db.scalar(select(models.User).where(models.User.username == username))
        user.role = "admin"
        db.commit()
        return user.id


def test_admin_requires_role_and_csrf(client, registered):
    assert client.get("/api/v1/admin/overview").status_code == 403
    assert (
        client.post(
            "/api/v1/admin/taxonomy/topics", json={"name": "Test"}, headers=csrf_headers(client)
        ).status_code
        == 403
    )
    promote()
    assert client.get("/api/v1/admin/overview").status_code == 200
    assert client.post("/api/v1/admin/taxonomy/topics", json={"name": "Test"}).status_code == 403
    assert (
        client.post(
            "/api/v1/admin/taxonomy/topics",
            json={"name": "Test"},
            headers={**csrf_headers(client), "Origin": "https://evil.example"},
        ).status_code
        == 403
    )
    client.cookies.clear()
    assert client.get("/api/v1/admin/audit").status_code == 401


def test_taxonomy_and_audit(registered):
    c = registered
    promote()
    h = csrf_headers(c)
    url = "/api/v1/admin/taxonomy/topics"
    created = c.post(url, json={"name": "О Постике"}, headers=h)
    assert created.status_code == 201, created.text
    item = created.json()["id"]
    assert c.post(url, json={"name": "О Постике"}, headers=h).status_code == 409
    assert c.get("/api/v1/admin/audit").json()[0]["action"] == "create"
    post = make_post(c, topic_ids=[item]).json()
    assert c.get(url).json()[0]["posts_count"] == 1
    assert (
        c.patch(f"{url}/{item}", json={"name": "Новости", "enabled": False}, headers=h).status_code
        == 200
    )
    assert c.get("/api/v1/topics").json() == []
    assert c.get(f"/api/v1/posts/{post['id']}").json()["topic_names"] == ["Новости"]
    assert make_post(c, topic_ids=[item]).status_code == 400
    assert c.delete(f"{url}/{item}", headers=h).status_code == 409
    audit = c.get("/api/v1/admin/audit").json()
    assert [r["action"] for r in audit] == ["update", "create"]
    assert audit[0]["details"]["after"]["enabled"] is False
    assert audit[0]["actor"] == "tester_01"
    assert audit[0]["actor_id"] > 0


def test_merge_tags_and_block_recreation(registered, topics):
    c = registered
    promote()
    h = csrf_headers(c)
    p = make_post(c, tag_names=["Linux", "GNU"]).json()
    url = "/api/v1/admin/taxonomy/tags"
    tags = {x["name"]: x["id"] for x in c.get(url).json()}
    assert c.post(url, json={"name": "linux"}, headers=h).status_code == 409
    assert (
        c.post(
            f"/api/v1/admin/tags/{tags['Linux']}/merge", json={"target_id": tags["GNU"]}, headers=h
        ).status_code
        == 200
    )
    assert c.get(f"/api/v1/posts/{p['id']}").json()["tag_names"] == ["GNU"]
    assert make_post(c, tag_names=["Linux"]).status_code == 400
    assert c.get("/api/v1/admin/audit").json()[0]["action"] == "merge"


def test_hide_restore_and_ranking(registered, topics):
    c = registered
    promote()
    h = csrf_headers(c)
    p = make_post(c).json()
    child = make_post(c, parent_id=p["id"]).json()
    c.get(f"/api/v1/posts/{p['id']}")
    assert c.get("/api/v1/authors/top").json()[0]["posts_count"] == 2
    assert c.get("/api/v1/posts?sort=popular").json()[0]["id"] == p["id"]
    url = f"/api/v1/admin/posts/{p['id']}"
    assert (
        c.patch(url, json={"is_hidden": True, "reason": "Проверка"}, headers=h).status_code == 200
    )
    assert c.get(url).json()["content_md"] == p["content_md"]
    assert c.get(f"/api/v1/posts/{p['id']}").status_code == 404
    assert c.get(f"/api/v1/posts/{p['id']}/continuations").status_code == 404
    assert c.patch(f"/api/v1/posts/{p['id']}", json={"title": "New"}, headers=h).status_code == 404
    assert make_post(c, parent_id=p["id"]).status_code == 400
    assert [x["id"] for x in c.get("/api/v1/posts").json()] == [child["id"]]
    assert c.get("/api/v1/posts/count").json()["count"] == 1
    assert c.get("/api/v1/authors/top").json()[0]["views_count"] == 0
    assert (
        c.patch(url, json={"is_hidden": False, "reason": "Восстановление"}, headers=h).status_code
        == 200
    )
    assert c.get(f"/api/v1/posts/{p['id']}").status_code == 200
    assert [x["action"] for x in c.get("/api/v1/admin/audit").json()] == ["restore", "hide"]


def test_user_role_and_block_revoke_sessions(registered):
    c = registered
    admin_id = promote()
    admin_cookies = dict(c.cookies)
    user = c.post(
        "/api/v1/auth/register",
        json={
            "username": "other_user",
            "email": "other@example.com",
            "password": "long-password-123",
        },
    )
    assert user.status_code == 201, user.text
    uid = user.json()["id"]
    other_cookies = dict(c.cookies)
    c.cookies.clear()
    for k, v in admin_cookies.items():
        c.cookies.set(k, v)
    h = csrf_headers(c)
    assert (
        c.patch(f"/api/v1/admin/users/{admin_id}", json={"role": "user"}, headers=h).status_code
        == 409
    )
    assert (
        c.patch(f"/api/v1/admin/users/{uid}", json={"role": "admin"}, headers=h).status_code == 200
    )
    assert (
        c.patch(f"/api/v1/admin/users/{uid}", json={"is_active": False}, headers=h).status_code
        == 200
    )
    assert c.get("/api/v1/admin/users").status_code == 200
    c.cookies.clear()
    for k, v in other_cookies.items():
        c.cookies.set(k, v)
    assert c.get("/api/v1/auth/me").status_code == 401
    assert (
        c.post(
            "/api/v1/auth/login",
            json={
                "email": user.json().get("email", "other@example.com"),
                "password": "long-password-123",
            },
        ).status_code
        == 401
    )


def test_first_admin_bootstrap(registered, monkeypatch):
    from contextlib import contextmanager
    import sys
    from app import admin_bootstrap

    class TestFactory:
        @contextmanager
        def begin(self):
            with next(app.dependency_overrides[get_db]()) as db:
                with db.begin():
                    yield db

    monkeypatch.setattr(admin_bootstrap, "SessionLocal", TestFactory())
    monkeypatch.setattr(sys, "argv", ["bootstrap", "tester_01"])
    admin_bootstrap.main()
    admin_bootstrap.main()
    assert registered.get("/api/v1/auth/me").status_code == 401
    assert (
        registered.post(
            "/api/v1/auth/login",
            json={"email": "tester@example.com", "password": "good-password-123"},
        ).json()["role"]
        == "admin"
    )
    log = registered.get("/api/v1/admin/audit").json()
    assert len(log) == 1 and log[0]["action"] == "bootstrap"
    assert log[0]["actor"] == "server-console" and log[0]["actor_id"] is None
