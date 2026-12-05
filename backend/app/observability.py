"""Bounded metric labels and allowlisted request logs (single Uvicorn worker)."""

import json
import logging
import sys
from datetime import datetime, timezone
from time import perf_counter
from uuid import uuid4

from fastapi import APIRouter, Depends, Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Counter, Gauge, Histogram
from prometheus_client import generate_latest
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.responses import JSONResponse

from .database import get_db
from .models import Post

logger = logging.getLogger("postik.requests")
logger.setLevel(logging.INFO)
logger.propagate = False
if not logger.handlers:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)

registry = CollectorRegistry()
requests = Counter(
    "postik_http_requests_total",
    "Completed HTTP requests",
    ["method", "route", "status"],
    registry=registry,
)
duration = Histogram(
    "postik_http_request_duration_seconds",
    "HTTP response time",
    ["method", "route"],
    registry=registry,
)
router = APIRouter()


class RequestTelemetry:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = uuid4().hex
        start = perf_counter()
        status = 500
        started = False
        event = "http_request"

        async def send_with_id(message):
            nonlocal status, started
            if message["type"] == "http.response.start":
                status = message["status"]
                started = True
                message["headers"] = [
                    (key, value)
                    for key, value in message.get("headers", [])
                    if key.lower() != b"x-request-id"
                ] + [(b"x-request-id", request_id.encode("ascii"))]
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception as exc:
            event = "database_error" if isinstance(exc, SQLAlchemyError) else "application_error"
            if started:
                # A partially sent response cannot be replaced. Do not expose exception text.
                raise RuntimeError("Response interrupted") from None
            await JSONResponse({"detail": "Internal server error"}, status_code=500)(
                scope, receive, send_with_id
            )
        finally:
            route = getattr(scope.get("route"), "path", None) or "unmatched"
            method = scope.get("method", "OTHER")
            if method not in {"GET", "POST", "PATCH", "PUT", "DELETE", "HEAD", "OPTIONS"}:
                method = "OTHER"
            elapsed = perf_counter() - start
            if route != "/metrics":
                requests.labels(method, route, str(status)).inc()
                duration.labels(method, route).observe(elapsed)
                if route == "/api/health" and status == 503:
                    event = "database_unavailable"
                level = "ERROR" if status >= 500 or event != "http_request" else "INFO"
                logger.log(
                    getattr(logging, level),
                    json.dumps(
                        {
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                            "level": level,
                            "event": event,
                            "method": method,
                            "route": route,
                            "status": status,
                            "result": "error" if status >= 400 or event != "http_request" else "ok",
                            "request_id": request_id,
                            "duration_ms": round(elapsed * 1000, 3),
                        }
                    ),
                )


@router.get("/metrics", include_in_schema=False)
def metrics(db: Session = Depends(get_db)):
    # Separate registry for per-scrape gauges: no stale business counts on a DB outage.
    snapshot = CollectorRegistry()
    ready = Gauge("postik_database_up", "Database query succeeded", registry=snapshot)
    published = Gauge("postik_published_posts", "Visible published posts", registry=snapshot)
    try:
        count = db.scalar(select(func.count(Post.id)).where(Post.is_hidden.is_(False)))
        ready.set(1)
        published.set(count or 0)
    except SQLAlchemyError:
        ready.set(0)
        published.set(float("nan"))
    return Response(
        generate_latest(registry) + generate_latest(snapshot), media_type=CONTENT_TYPE_LATEST
    )
