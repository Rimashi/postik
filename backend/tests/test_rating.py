from datetime import datetime, timezone

from app import models
from app.database import get_db
from app.main import app
from sqlalchemy import insert

from .test_api import make_post


def test_rating_order_before_pagination_and_visibility(registered, topics):
    client = registered
    ids = []
    for i in range(5):
        response = make_post(client, title=f"Публикация {i}")
        assert response.status_code == 201, response.text
        ids.append(response.json()["id"])
    voter = client.get("/api/v1/auth/me").json()["id"]
    with next(app.dependency_overrides[get_db]()) as db:
        for pid, score in ((ids[0], 1), (ids[3], -1), (ids[4], 1)):
            db.execute(insert(models.post_votes).values(user_id=voter, post_id=pid, value=score))
        # Equal publication timestamps demonstrate stable ID tie-breaking.
        for pid in ids:
            db.get(models.Post, pid).published_at = datetime(2026, 12, 1, tzinfo=timezone.utc)
        hidden = db.get(models.Post, ids[4])
        hidden.is_hidden = True
        hidden.status = "blocked"
        db.get(models.Post, ids[3]).views_count = 100
        db.commit()
    response = client.get("/api/v1/posts?sort=rating")
    assert response.status_code == 200, response.text
    rows = response.json()
    assert [row["id"] for row in rows] == [ids[0], ids[2], ids[1], ids[3]]
    assert [row["score"] for row in rows] == [1, 0, 0, -1]
    page = client.get("/api/v1/posts?sort=rating&limit=2&offset=2").json()
    assert [row["id"] for row in page] == [ids[1], ids[3]]
    assert client.get("/api/v1/posts?sort=popular").json()[0]["id"] == ids[3]
    assert client.get("/api/v1/posts?sort=new").json()[0]["id"] == ids[3]
    assert client.get("/api/v1/posts?sort=unknown").status_code == 422
