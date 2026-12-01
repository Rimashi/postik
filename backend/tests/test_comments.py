from app import models
from app.database import get_db
from app.main import app
from .conftest import csrf_headers
from .test_api import make_post


def test_comments_shared_with_other_users_and_count(registered, topics):
    c = registered
    post_id = make_post(c).json()["id"]
    url = f"/api/v1/posts/{post_id}/comments"
    assert c.get(url).json() == []
    assert c.post(url, json={"text": "test"}).status_code == 403
    root = c.post(url, json={"text": "  Hello <world>  "}, headers=csrf_headers(c))
    assert root.status_code == 201, root.text
    first = root.json()
    assert first["text"] == "Hello <world>"
    assert first["author_username"] == "tester_01"
    c.cookies.clear()
    assert c.get(url).json() == [first]
    assert c.post(url, json={"text": "guest"}).status_code == 401
    assert (
        c.post(
            "/api/v1/auth/register",
            json={
                "username": "second_reader",
                "email": "reader@example.com",
                "password": "long-password-123",
            },
        ).status_code
        == 201
    )
    reply = c.post(url, json={"text": "Reply", "parent_id": first["id"]}, headers=csrf_headers(c))
    assert reply.status_code == 201, reply.text
    assert reply.json()["author_username"] == "second_reader"
    assert reply.json()["parent_id"] == first["id"]
    assert c.get(url).json() == [first, reply.json()]
    assert c.get(f"/api/v1/posts/{post_id}").json()["comments_count"] == 2
    assert c.get("/api/v1/posts").json()[0]["comments_count"] == 2


def test_comment_validation_and_hidden_post(registered, topics):
    c = registered
    first_id = make_post(c).json()["id"]
    second_id = make_post(c).json()["id"]
    url = f"/api/v1/posts/{first_id}/comments"
    headers = csrf_headers(c)
    for payload in ({"text": "   "}, {"text": "a" * 4001}, {"text": "a", "author_id": 9}):
        assert c.post(url, json=payload, headers=headers).status_code == 422
    assert (
        c.post(
            url, json={"text": "a"}, headers={**headers, "Origin": "https://evil.example"}
        ).status_code
        == 403
    )
    root = c.post(url, json={"text": "a"}, headers=headers).json()
    assert (
        c.post(
            f"/api/v1/posts/{second_id}/comments",
            json={"text": "a", "parent_id": root["id"]},
            headers=headers,
        ).status_code
        == 400
    )
    assert c.post(url, json={"text": "a", "parent_id": 9999}, headers=headers).status_code == 400
    assert c.get("/api/v1/posts/9999/comments").status_code == 404
    with next(app.dependency_overrides[get_db]()) as db:
        db.get(models.Post, first_id).is_hidden = True
        db.commit()
    assert c.get(url).status_code == 404
    assert c.post(url, json={"text": "a"}, headers=headers).status_code == 404
    with next(app.dependency_overrides[get_db]()) as db:
        db.get(models.Post, first_id).is_hidden = False
        db.commit()
    assert c.get(url).json() == [root]
