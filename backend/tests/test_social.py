from fastapi.testclient import TestClient
from app import models
from app.database import get_db
from app.main import app
from .conftest import csrf_headers
from .test_api import make_post


def register_reader(client):
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "second_reader",
            "email": "reader@example.com",
            "password": "long-password-123",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_social_shared_across_independent_sessions(registered, topics):
    author = registered
    author_id = author.get("/api/v1/auth/me").json()["id"]
    post_id = make_post(author).json()["id"]
    comment = author.post(
        f"/api/v1/posts/{post_id}/comments", json={"text": "Hello"}, headers=csrf_headers(author)
    ).json()
    comment_id = comment["id"]
    with TestClient(app, base_url="http://testserver") as reader:
        register_reader(reader)
        headers = csrf_headers(reader)
        base = "/api/v1/social"
        follow = f"{base}/follows/{author_id}"
        post_vote = f"{base}/posts/{post_id}/vote"
        comment_vote = f"{base}/comments/{comment_id}/vote"
        bookmark = f"{base}/bookmarks/{post_id}"
        interest = f"{base}/interests/1"
        for url in (follow, bookmark, interest):
            assert reader.put(url, json={"enabled": True}).status_code == 403
            for _ in range(2):
                assert reader.put(url, json={"enabled": True}, headers=headers).json() == {
                    "enabled": True
                }
        assert reader.put(post_vote, json={"value": 1}, headers=headers).json() == {
            "value": 1,
            "score": 1,
        }
        assert reader.put(post_vote, json={"value": 1}, headers=headers).json()["score"] == 1
        assert reader.put(comment_vote, json={"value": -1}, headers=headers).json()["score"] == -1
        assert author.get(f"/api/v1/posts/{post_id}").json()["score"] == 1
        assert author.get(f"/api/v1/posts/{post_id}/comments").json()[0]["score"] == -1
        assert author.get(f"{base}/me").json()["following"] == []
        assert author.get(f"{base}/me").json()["votes"] == {}
        assert reader.get("/api/v1/posts?collection=following").json()[0]["id"] == post_id
        assert reader.get("/api/v1/posts?collection=bookmarks").json()[0]["id"] == post_id
        # A new session for the same reader restores all personal settings from PostgreSQL/ORM.
        reader.cookies.clear()
        assert reader.get(f"{base}/me").status_code == 401
        assert reader.get("/api/v1/posts?collection=following").status_code == 401
        assert reader.put(post_vote, json={"value": 1}).status_code == 401
        assert (
            reader.post(
                "/api/v1/auth/login",
                json={"email": "reader@example.com", "password": "long-password-123"},
            ).status_code
            == 200
        )
        state = reader.get(f"{base}/me").json()
        assert state == {
            "following": [author_id],
            "saved": [post_id],
            "interests": [1],
            "votes": {str(post_id): 1},
            "comment_votes": {str(comment_id): -1},
        }
        headers = csrf_headers(reader)
        assert reader.put(post_vote, json={"value": -1}, headers=headers).json()["score"] == -1
        assert reader.put(post_vote, json={"value": 0}, headers=headers).json()["score"] == 0
        assert reader.put(comment_vote, json={"value": 0}, headers=headers).json()["score"] == 0
        for url in (follow, bookmark, interest):
            assert reader.put(url, json={"enabled": False}, headers=headers).status_code == 200
        assert reader.get("/api/v1/posts?collection=following").json() == []
        assert reader.get("/api/v1/posts?collection=bookmarks").json() == []


def test_social_validation_and_hidden_post(registered, topics):
    client = registered
    uid = client.get("/api/v1/auth/me").json()["id"]
    pid = make_post(client).json()["id"]
    cid = client.post(
        f"/api/v1/posts/{pid}/comments", json={"text": "Hello"}, headers=csrf_headers(client)
    ).json()["id"]
    headers = csrf_headers(client)
    base = "/api/v1/social"
    assert (
        client.put(f"{base}/follows/{uid}", json={"enabled": True}, headers=headers).status_code
        == 400
    )
    assert (
        client.put(f"{base}/follows/9999", json={"enabled": True}, headers=headers).status_code
        == 404
    )
    assert (
        client.put(f"{base}/interests/9999", json={"enabled": True}, headers=headers).status_code
        == 404
    )
    for value in (2, True, "1"):
        assert (
            client.put(
                f"{base}/posts/{pid}/vote", json={"value": value}, headers=headers
            ).status_code
            == 422
        )
    assert (
        client.put(
            f"{base}/posts/{pid}/vote",
            json={"value": 1},
            headers={**headers, "Origin": "https://evil.example"},
        ).status_code
        == 403
    )
    with next(app.dependency_overrides[get_db]()) as db:
        db.get(models.Post, pid).is_hidden = True
        db.commit()
    assert (
        client.put(f"{base}/posts/{pid}/vote", json={"value": 1}, headers=headers).status_code
        == 404
    )
    assert (
        client.put(f"{base}/comments/{cid}/vote", json={"value": 1}, headers=headers).status_code
        == 404
    )
    assert (
        client.put(f"{base}/bookmarks/{pid}", json={"enabled": True}, headers=headers).status_code
        == 404
    )


def test_profile_fields_returned_and_public_author_info(registered, topics):
    client = registered
    pid = make_post(client).json()["id"]
    fields = {"bio": "О себе", "city": "столица мира", "other_site": "в разработке"}
    response = client.patch("/api/v1/users/me", json=fields, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    for path in ("/api/v1/auth/me", "/api/v1/users/tester_01"):
        assert all(client.get(path).json()[k] == v for k, v in fields.items())
    with TestClient(app, base_url="http://testserver") as guest:
        post = guest.get(f"/api/v1/posts/{pid}").json()
        assert (post["author_bio"], post["author_city"], post["author_other_site"]) == tuple(
            fields.values()
        )
        assert "email" not in guest.get("/api/v1/users/tester_01").json()
