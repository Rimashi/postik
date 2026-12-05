import json
from unittest.mock import patch

from sqlalchemy.exc import OperationalError

from app.database import get_db
from app.main import app
from app.observability import logger


def test_structured_request_and_safe_labels(client):
    marker = "secret-marker-do-not-log"
    with patch.object(logger, "log") as capture:
        response = client.get(
            f"/api/v1/users/{marker}?token={marker}", headers={"X-Request-ID": marker}
        )
    assert response.status_code == 404
    record = json.loads(capture.call_args.args[1])
    assert record["route"] == "/api/v1/users/{username}"
    assert record["request_id"] == response.headers["x-request-id"]
    assert record["status"] == 404 and record["result"] == "error"
    assert marker not in json.dumps(record)
    with patch.object(logger, "log") as capture:
        client.post("/api/v1/auth/login", json={"password": marker, "email": "a@b.com"})
    assert marker not in capture.call_args.args[1]
    result = client.get("/metrics")
    assert result.status_code == 200
    assert "postik_database_up 1.0" in result.text
    assert "postik_published_posts 0.0" in result.text
    assert "postik_http_requests_total" in result.text
    assert "postik_http_request_duration_seconds_bucket" in result.text
    assert marker not in result.text


def test_database_outage_is_visible_without_leaking_details(client):
    class Offline:
        def execute(self, *args):
            raise OperationalError("secret-sql", {}, Exception("secret-db-password"))

        scalar = execute

    old = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = lambda: Offline()
    try:
        with patch.object(logger, "log") as capture:
            response = client.get("/api/health")
        assert response.status_code == 503
        record = json.loads(capture.call_args.args[1])
        assert record["event"] == "database_unavailable"
        assert "secret-" not in response.text + json.dumps(record)
        result = client.get("/metrics")
        assert "postik_database_up 0.0" in result.text
        assert "postik_published_posts NaN" in result.text
        assert "secret-" not in result.text
    finally:
        app.dependency_overrides[get_db] = old
    assert client.get("/api/health").status_code == 200


def test_business_metric_and_unhandled_error(registered):
    from .test_api import make_post, put_topic

    put_topic(registered)
    assert make_post(registered).status_code == 201
    assert "postik_published_posts 1.0" in registered.get("/metrics").text
    with patch.object(logger, "log") as capture:
        response = registered.get("/not-a-route-secret-marker")
    assert response.status_code == 404
    assert json.loads(capture.call_args.args[1])["route"] == "unmatched"

    def fail():
        raise OperationalError("secret-sql", {}, Exception("secret-db-password"))

    old = app.dependency_overrides[get_db]
    app.dependency_overrides[get_db] = fail
    try:
        with patch.object(logger, "log") as capture:
            response = registered.get("/api/v1/posts")
        assert response.status_code == 500
        record = json.loads(capture.call_args.args[1])
        assert record["event"] == "database_error"
        assert "secret-" not in response.text + json.dumps(record)
    finally:
        app.dependency_overrides[get_db] = old
    result = registered.get("/metrics").text
    assert 'postik_http_requests_total{method="GET",route="/api/v1/posts",status="500"}' in result
    assert "not-a-route-secret-marker" not in result
