from fastapi.testclient import TestClient
from app import media
from app.main import app
from .conftest import csrf_headers
from .test_admin import promote
from .test_coauthors import register
from .test_media import png_bytes
from .test_api import make_post


def data(**changes):
    return {
        "title": "Private work",
        "summary": "Draft summary",
        "content_md": "Private text",
        "format": "article",
        "topic_ids": [1],
        "tag_names": ["DraftTag"],
        **changes,
    }


def test_draft_visibility_invitation_edit_and_publish(registered, topics, tmp_path, monkeypatch):
    owner = registered
    h = csrf_headers(owner)
    monkeypatch.setattr(media, "UPLOAD_DIR", tmp_path)
    with (
        TestClient(app, base_url="http://testserver") as member,
        TestClient(app, base_url="http://testserver") as stranger,
    ):
        uid = register(member, "draft_member")
        register(stranger, "draft_stranger")
        mh, sh = csrf_headers(member), csrf_headers(stranger)
        body = data(client_draft_id="draft-test-private-12345", coauthor_names=["draft_member"])
        created = owner.post("/api/v1/work", json=body, headers=h)
        assert created.status_code == 201, created.text
        draft = created.json()
        pid = draft["id"]
        work, public = f"/api/v1/work/{pid}", f"/api/v1/posts/{pid}"
        assert draft["status"] == "draft" and draft["published_at"] is None
        assert owner.post("/api/v1/work", json=body, headers=h).json()["id"] == pid
        assert (
            owner.post(
                "/api/v1/work", json={**body, "content_md": "Changed offline"}, headers=h
            ).status_code
            == 409
        )
        assert owner.get("/api/v1/posts").json() == []
        assert owner.get("/api/v1/posts?collection=mine").json() == []
        assert stranger.get("/api/v1/posts/count").json()["count"] == 0
        assert stranger.get("/api/v1/authors/top").json() == []
        assert stranger.get("/api/v1/tags").json() == []
        for c in (owner, member, stranger):
            assert c.get(public).status_code == 404
            assert c.get(public + "/comments").status_code == 404
        assert stranger.get(work).status_code == 404
        assert stranger.get("/api/v1/work").json() == []
        assert member.get(work).status_code == 404
        assert member.get("/api/v1/coauthors/me").json()[0]["post_status"] == "draft"
        assert (
            member.put(
                f"/api/v1/coauthors/posts/{pid}/decision", json={"action": "accept"}, headers=mh
            ).status_code
            == 200
        )
        assert member.get(work).status_code == 200
        assert member.get("/api/v1/work").json()[0]["id"] == pid
        assert (
            member.put(
                work,
                json={"content_md": "shared", "edit_revision": 1, "title": "unauthorized"},
                headers=mh,
            ).status_code
            == 403
        )
        edited = member.put(work, json={"content_md": "shared", "edit_revision": 1}, headers=mh)
        assert edited.status_code == 200, edited.text
        assert edited.json()["edit_revision"] == 2 and edited.json()["title"] == body["title"]
        assert owner.put(work, json=data(edit_revision=1), headers=h).status_code == 409
        assert (
            member.post(work + "/publish", json={"edit_revision": 2}, headers=mh).status_code == 403
        )
        assert stranger.put(work, json=data(edit_revision=2), headers=sh).status_code == 404
        # Private uploaded cover cannot be retrieved by another account or the old public route.
        upload = owner.post(
            f"/api/v1/uploads?post_id={pid}",
            content=png_bytes(),
            headers={**h, "Content-Type": "image/png"},
        )
        assert upload.status_code == 201, upload.text
        url = upload.json()["url"]
        assert owner.get(url).status_code == 200
        assert member.get(url).status_code == 200
        assert stranger.get(url).status_code == 404
        assert stranger.get("/api/v1/uploads/" + url.rsplit("/", 1)[-1]).status_code == 404
        assert (
            stranger.post(
                f"/api/v1/uploads?post_id={pid}",
                content=png_bytes(),
                headers={**sh, "Content-Type": "image/png"},
            ).status_code
            == 404
        )
        # No CSRF means no write.
        assert owner.put(work, json=data(edit_revision=2)).status_code == 403
        saved = owner.put(
            work, json=data(content_md="shared", cover_url=url, edit_revision=2), headers=h
        )
        assert saved.status_code == 200, saved.text
        result = owner.post(work + "/publish", json={"edit_revision": 3}, headers=h)
        assert result.status_code == 200, result.text
        assert (
            result.json()["post"]["id"] == pid
            and result.json()["post"]["coauthors"][0]["id"] == uid
        )
        assert stranger.get(public).json()["content_md"] == "shared"
        assert stranger.get(url).status_code == 200
        assert owner.get("/api/v1/work").json() == []
        assert owner.get("/api/v1/tags").json()[0]["name"] == "DraftTag"
        assert owner.delete(work + "?revision=4", headers=h).status_code == 403


def test_moderation_review_warnings_and_session_revocation(registered, topics):
    admin = registered
    promote()
    ah = csrf_headers(admin)
    with (
        TestClient(app, base_url="http://testserver") as owner,
        TestClient(app, base_url="http://testserver") as member,
    ):
        uid = register(owner, "moderated_author")
        member_id = register(member, "innocent_member")
        oh, mh = csrf_headers(owner), csrf_headers(member)
        draft = owner.post(
            "/api/v1/work", json={"client_draft_id": "draft-empty-123456"}, headers=oh
        ).json()
        assert draft["title"] == "" and draft["published_at"] is None
        assert admin.get(f"/api/v1/admin/posts/{draft['id']}").status_code == 404
        assert (
            admin.patch(
                f"/api/v1/admin/posts/{draft['id']}",
                json={"is_hidden": False, "reason": "test"},
                headers=ah,
            ).status_code
            == 404
        )
        assert (
            owner.post(
                f"/api/v1/work/{draft['id']}/publish", json={"edit_revision": 1}, headers=oh
            ).status_code
            == 422
        )
        assert owner.delete(f"/api/v1/work/{draft['id']}?revision=1", headers=oh).status_code == 204
        p = make_post(owner, coauthor_names=["innocent_member"]).json()
        pid = p["id"]
        assert (
            member.put(
                f"/api/v1/coauthors/posts/{pid}/decision", json={"action": "accept"}, headers=mh
            ).status_code
            == 200
        )
        work = f"/api/v1/work/{pid}"
        moderation = f"/api/v1/admin/posts/{pid}/moderate"
        assert (
            owner.post(
                moderation, json={"action": "blocked", "reason": "test"}, headers=oh
            ).status_code
            == 403
        )
        assert (
            admin.post(
                moderation,
                json={"action": "revision", "reason": "Fix typo", "warn_user_ids": [uid]},
                headers=ah,
            ).status_code
            == 422
        )
        assert (
            admin.post(
                moderation, json={"action": "revision", "reason": "Fix typo"}, headers=ah
            ).json()["status"]
            == "revision"
        )
        assert owner.get("/api/v1/work/warnings").json() == []
        assert admin.get(f"/api/v1/posts/{pid}").status_code == 404
        revision = owner.get(work).json()["edit_revision"]
        saved = owner.put(
            work, json=data(edit_revision=revision, content_md="Corrected"), headers=oh
        )
        assert saved.status_code == 200, saved.text
        assert (
            owner.post(work + "/publish", json={"edit_revision": revision + 1}, headers=oh).json()[
                "status"
            ]
            == "review"
        )
        assert owner.put(work, json=data(edit_revision=revision + 2), headers=oh).status_code == 409
        assert (
            admin.post(
                moderation, json={"action": "approve", "reason": "Fixed"}, headers=ah
            ).json()["status"]
            == "published"
        )
        assert admin.get(f"/api/v1/posts/{pid}").json()["content_md"] == "Corrected"
        # Five explicit, independently moderated incidents; the innocent coauthor is not warned.
        ids = [pid] + [make_post(owner).json()["id"] for _ in range(4)]
        for n, post_id in enumerate(ids, 1):
            path = f"/api/v1/admin/posts/{post_id}/moderate"
            result = admin.post(
                path,
                json={"action": "blocked", "reason": f"Violation {n}", "warn_user_ids": [uid]},
                headers=ah,
            )
            assert result.status_code == 200, result.text
            assert (
                admin.post(
                    path,
                    json={"action": "blocked", "reason": "repeat", "warn_user_ids": [uid]},
                    headers=ah,
                ).status_code
                == 409
            )
            if n < 5:
                assert len(owner.get("/api/v1/work/warnings").json()) == n
        assert owner.get("/api/v1/auth/me").status_code == 401
        assert member.get("/api/v1/auth/me").status_code == 200
        assert admin.get(f"/api/v1/admin/users/{member_id}/warnings").json() == []
        warnings = admin.get(f"/api/v1/admin/users/{uid}/warnings").json()
        assert len(warnings) == 5
        assert (
            admin.patch(
                f"/api/v1/admin/users/{uid}", json={"is_active": True}, headers=ah
            ).status_code
            == 409
        )
        assert (
            admin.post(
                f"/api/v1/admin/warnings/{warnings[0]['id']}/revoke",
                json={"name": "Reviewed"},
                headers=ah,
            ).status_code
            == 200
        )
        assert (
            admin.patch(
                f"/api/v1/admin/users/{uid}", json={"is_active": True}, headers=ah
            ).status_code
            == 200
        )
        assert owner.get("/api/v1/auth/me").status_code == 401  # old session remains revoked
        assert any(row["action"] == "auto_ban" for row in admin.get("/api/v1/admin/audit").json())
