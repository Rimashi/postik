from fastapi.testclient import TestClient

from app.main import app
from .conftest import csrf_headers
from .test_api import make_post


def register(client, name):
    response = client.post(
        "/api/v1/auth/register",
        json={"username": name, "email": f"{name}@example.com", "password": "long-password-123"},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_consent_edit_revision_and_removal(registered, topics):
    owner = registered
    owner_headers = csrf_headers(owner)
    with (
        TestClient(app, base_url="http://testserver") as member,
        TestClient(app, base_url="http://testserver") as stranger,
    ):
        uid = register(member, "coauthor")
        register(stranger, "outsider")
        headers = csrf_headers(member)
        stranger_headers = csrf_headers(stranger)
        response = make_post(owner, coauthor_names=["coauthor"])
        assert response.status_code == 201, response.text
        post = response.json()
        assert post["coauthors"] == []
        pid = post["id"]
        path = f"/api/v1/posts/{pid}"
        invitation = f"/api/v1/coauthors/posts/{pid}"
        edit = {"content_md": "Edited content", "edit_revision": 1}
        assert member.patch(path, json=edit, headers=headers).status_code == 403
        assert member.get(invitation).status_code == 403
        assert stranger.get("/api/v1/coauthors/me").json() == []
        assert (
            stranger.put(
                f"{invitation}/decision", json={"action": "accept"}, headers=stranger_headers
            ).status_code
            == 404
        )
        assert member.put(f"{invitation}/decision", json={"action": "accept"}).status_code == 403
        assert member.get("/api/v1/coauthors/me").json()[0]["status"] == "pending"
        assert owner.get(invitation).json() == [
            {"user_id": uid, "username": "coauthor", "status": "pending"}
        ]
        assert (
            member.put(
                f"{invitation}/decision", json={"action": "accept"}, headers=headers
            ).status_code
            == 200
        )
        fields = {"bio": "Соавтор", "city": "Москва", "other_site": "В разработке"}
        assert member.patch("/api/v1/users/me", json=fields, headers=headers).status_code == 200
        assert stranger.get(path).json()["coauthors"] == [
            {"id": uid, "username": "coauthor", "is_active": True, **fields}
        ]
        assert stranger.get("/api/v1/posts?author=coauthor").json()[0]["id"] == pid
        assert member.get("/api/v1/posts?collection=mine").json()[0]["id"] == pid
        assert any(row["id"] == uid for row in stranger.get("/api/v1/authors/top").json())
        assert (
            stranger.put(
                f"/api/v1/social/follows/{uid}", json={"enabled": True}, headers=stranger_headers
            ).status_code
            == 200
        )
        assert stranger.get("/api/v1/posts?collection=following").json()[0]["id"] == pid
        assert (
            member.post(invitation, json={"username": "outsider"}, headers=headers).status_code
            == 403
        )
        assert (
            member.patch(path, json={**edit, "title": "Nope"}, headers=headers).status_code == 403
        )
        assert (
            member.patch(path, json={"content_md": "No revision"}, headers=headers).status_code
            == 422
        )
        assert stranger.patch(path, json=edit, headers=stranger_headers).status_code == 403
        saved = member.patch(path, json=edit, headers=headers)
        assert saved.status_code == 200, saved.text
        assert saved.json()["edit_revision"] == 2
        assert (
            owner.patch(
                path, json={"content_md": "Stale", "edit_revision": 1}, headers=owner_headers
            ).status_code
            == 409
        )
        assert owner.get(path).json()["content_md"] == "Edited content"
        assert member.delete(f"{invitation}/{uid}", headers=headers).status_code == 403
        assert owner.delete(f"{invitation}/{uid}", headers=owner_headers).status_code == 200
        assert (
            member.patch(
                path, json={"content_md": "Revoked", "edit_revision": 2}, headers=headers
            ).status_code
            == 403
        )
        assert owner.get(path).json()["coauthors"] == []
        assert member.get("/api/v1/posts?collection=mine").json() == []
        assert (
            owner.post(invitation, json={"username": "coauthor"}, headers=owner_headers).status_code
            == 201
        )
        assert (
            member.put(
                f"{invitation}/decision", json={"action": "decline"}, headers=headers
            ).status_code
            == 200
        )
        assert owner.get(invitation).json() == []


def test_invalid_invitation_rolls_back_creation_and_hidden_post(registered, topics):
    owner = registered
    headers = csrf_headers(owner)
    with TestClient(app, base_url="http://testserver") as reader:
        uid = register(reader, "reader01")
        for names in (["notfound"], ["tester_01"], ["reader01", "reader01"]):
            assert make_post(owner, coauthor_names=names).status_code in (404, 422)
        assert owner.get("/api/v1/posts/count").json()["count"] == 0
        post = make_post(owner, coauthor_names=["reader01"]).json()
        pid = post["id"]
        path = f"/api/v1/coauthors/posts/{pid}"
        assert owner.post(path, json={"username": "reader01"}, headers=headers).status_code == 201
        assert len(owner.get(path).json()) == 1
        assert (
            reader.put(
                f"{path}/decision", json={"action": "accept"}, headers=csrf_headers(reader)
            ).status_code
            == 200
        )
        # Moderate directly via real ORM (admin moderation is covered separately).
        from app.database import get_db
        from app import models

        with next(app.dependency_overrides[get_db]()) as db:
            db.get(models.Post, pid).is_hidden = True
            db.commit()
        assert reader.get("/api/v1/coauthors/me").json() == []
        assert owner.get(path).status_code == 404
        assert owner.delete(f"{path}/{uid}", headers=headers).status_code == 404
        assert (
            reader.patch(
                f"/api/v1/posts/{pid}",
                json={"content_md": "Denied", "edit_revision": 1},
                headers=csrf_headers(reader),
            ).status_code
            == 404
        )


def test_follow_all_confirmed_authors(registered, topics):
    owner = registered
    owner_id = owner.get("/api/v1/auth/me").json()["id"]
    with (
        TestClient(app, base_url="http://testserver") as member,
        TestClient(app, base_url="http://testserver") as reader,
        TestClient(app, base_url="http://testserver") as pending,
    ):
        uid = register(member, "coauthor")
        register(reader, "reader")
        pending_id = register(pending, "pending_author")
        response = make_post(owner, coauthor_names=["coauthor", "pending_author"])
        assert response.status_code == 201, response.text
        pid = response.json()["id"]
        path = f"/api/v1/social/posts/{pid}/follows"
        h = csrf_headers(reader)
        assert reader.put(path).status_code == 403
        assert reader.put(path, headers=h).json()["author_ids"] == [owner_id]
        assert (
            member.put(
                f"/api/v1/coauthors/posts/{pid}/decision",
                json={"action": "accept"},
                headers=csrf_headers(member),
            ).status_code
            == 200
        )
        # Already following an unrelated user: bulk follow must not unsubscribe them.
        assert (
            reader.put(
                f"/api/v1/social/follows/{pending_id}", json={"enabled": True}, headers=h
            ).status_code
            == 200
        )
        for _ in range(2):
            result = reader.put(path, headers=h)
            assert result.status_code == 200, result.text
            assert set(result.json()["author_ids"]) == {owner_id, uid}
            assert set(result.json()["following"]) == {owner_id, uid, pending_id}
        assert set(reader.get("/api/v1/social/me").json()["following"]) == {
            owner_id,
            uid,
            pending_id,
        }
        assert owner.put(path, headers=csrf_headers(owner)).json()["author_ids"] == [uid]
        assert member.put(path, headers=csrf_headers(member)).json()["author_ids"] == [owner_id]
        assert reader.put("/api/v1/social/posts/999999/follows", headers=h).status_code == 404
