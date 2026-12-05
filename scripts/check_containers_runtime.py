"""Проверка контейнерного стека: сеть, non-root, SIGTERM, health, volume."""

import json
import math
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from pathlib import Path

root = Path(__file__).resolve().parents[1]
compose_args = [
    "docker",
    "compose",
    "--env-file",
    str(root / ".env"),
    "-f",
    str(root / "compose.yml"),
]


def cmd(*args, capture=False):
    return subprocess.run(
        [*compose_args, *args],
        check=True,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
    )


def check_url(url, attempts=15):
    for _attempt in range(attempts):
        try:
            with urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return response.read()
        except Exception:
            time.sleep(2)
    raise SystemExit("HTTP unavailable: " + url)


def sql(statement):
    return cmd(
        "exec",
        "-T",
        "db",
        "psql",
        "-X",
        "-U",
        "postik",
        "-d",
        "postik",
        "-Atc",
        statement,
        capture=True,
    ).stdout.strip()


def container_identity(service):
    container_id = cmd("ps", "-q", service, capture=True).stdout.strip()
    assert container_id, f"No running container: {service}"
    started_at = subprocess.run(
        ["docker", "inspect", "-f", "{{.State.StartedAt}}", container_id],
        check=True,
        text=True,
        capture_output=True,
    ).stdout.strip()
    return container_id, started_at


def metric_snapshot():
    output = cmd(
        "exec",
        "-T",
        "api",
        "python",
        "-c",
        "from urllib.request import urlopen; "
        "print(urlopen('http://127.0.0.1:8000/metrics', timeout=10).read().decode())",
        capture=True,
    ).stdout
    names = {"postik_database_up", "postik_published_posts"}
    return {
        parts[0]: float(parts[1])
        for line in output.splitlines()
        if (parts := line.split()) and parts[0] in names
    }


def check_database_outage():
    """Regression: DB outage must be observable and recovery must not restart API."""
    health = "http://127.0.0.1:8088/api/health"
    before = container_identity("api")
    baseline = metric_snapshot()
    assert baseline["postik_database_up"] == 1
    assert math.isfinite(baseline["postik_published_posts"])
    marker = "lr8-ci-query-marker"
    try:
        cmd("stop", "-t", "20", "db")
        request = Request(f"{health}?probe={marker}", headers={"X-Request-ID": marker})
        try:
            with urlopen(request, timeout=10) as response:
                raise AssertionError(f"Expected HTTP 503, got {response.status}")
        except HTTPError as exc:
            with exc:
                assert exc.code == 503, f"Unexpected HTTP status: {exc.code}"
                assert json.load(exc) == {"detail": "Database unavailable"}
                request_id = exc.headers.get("X-Request-ID")
                assert request_id and request_id != marker
        metrics = metric_snapshot()
        assert metrics["postik_database_up"] == 0
        assert math.isnan(metrics["postik_published_posts"])
        # Match the exact failed request; never print raw application logs in CI.
        logs = cmd("logs", "--no-color", "--no-log-prefix", "api", capture=True).stdout
        entries = []
        for line in logs.splitlines():
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if isinstance(entry, dict) and entry.get("request_id") == request_id:
                entries.append(entry)
        assert len(entries) == 1, "Missing or duplicate structured request log"
        entry = entries[0]
        assert entry["event"] == "database_unavailable"
        assert entry["status"] == 503 and entry["level"] == "ERROR"
        assert entry["route"] == "/api/health" and entry["result"] == "error"
        assert entry["duration_ms"] >= 0 and entry["timestamp"]
        assert marker not in json.dumps(entry), "Untrusted input leaked into request log"
        print("OK: DB outage -> HTTP 503, JSON log, database_up=0, published_posts=NaN")
    finally:
        # Restore even when an assertion fails; do not recreate or restart API.
        cmd("start", "db")
    assert json.loads(check_url(health)) == {"status": "ok", "database": "ok"}
    assert container_identity("api") == before, "API restarted during DB outage"
    assert metric_snapshot() == baseline, "Metrics did not recover"
    assert sql("SELECT count(*) FROM topics WHERE slug='container-volume-check'") == "1"
    print("OK: DB recovery -> HTTP 200, metrics and data preserved, API not restarted")


def main():
    config = json.loads(cmd("config", "--format", "json", capture=True).stdout)
    assert config["name"] == "postik_stack", "Unexpected Compose project"
    services = config["services"]
    for name in ["db", "migrate", "api", "web"]:
        assert name in services, f"No service {name}"
    for name in ["db", "migrate", "api"]:
        assert not services[name].get("ports"), f"Unexpected published ports: {name}"
    assert services["db"].get("volumes"), "DB must have persistent volume"
    for name in ["db", "api", "web"]:
        assert services[name].get("healthcheck"), f"Missing healthcheck: {name}"
    for name in ["db", "api", "web"]:
        assert services[name].get("mem_limit") and services[name].get("cpus"), f"No limits: {name}"

    cmd("up", "-d", "--build", "--wait")
    assert check_url("http://127.0.0.1:8088/api/health")
    check_url("http://127.0.0.1:8088/")  # SPA must respond with HTTP 200
    uid = cmd("exec", "-T", "api", "id", "-u", capture=True).stdout.strip()
    web_uid = cmd("exec", "-T", "web", "id", "-u", capture=True).stdout.strip()
    assert uid != "0" and web_uid != "0", f"Root UID is forbidden: api={uid}, web={web_uid}"
    assert sql("SELECT count(*) FROM alembic_version") == "1"
    # Контрольная запись создаётся в PostgreSQL контейнерного стека, не в dev-БД.
    sql(
        "INSERT INTO topics(name, slug) VALUES('Проверка сохранности данных','container-volume-check') ON CONFLICT(slug) DO NOTHING"
    )
    assert sql("SELECT count(*) FROM topics WHERE slug='container-volume-check'") == "1"
    # Проверка остановки по SIGTERM: ожидаем именно успешную остановку процесса.
    cmd("stop", "-t", "20", "api")
    # inspect подтверждает, что Docker не применил принудительный SIGKILL (137).
    stopped_id = cmd("ps", "-a", "-q", "api", capture=True).stdout.strip()
    inspect = subprocess.run(
        [
            "docker",
            "inspect",
            "-f",
            "{{.State.ExitCode}} {{.State.OOMKilled}}",
            stopped_id,
        ],
        check=True,
        text=True,
        capture_output=True,
    ).stdout.strip()
    assert inspect.split()[0] in ("0", "143") and inspect.endswith("false"), inspect
    # Перезапуск после остановки; docker compose восстанавливает healthy-сервис.
    cmd("up", "-d", "--wait", "api")
    assert check_url("http://127.0.0.1:8088/api/health")
    # ЛР8: реальный отказ PostgreSQL, затем восстановление без перезапуска API.
    check_database_outage()
    # Принудительно пересоздаём СУБД, но volume НЕ удаляем.
    cmd("up", "-d", "--force-recreate", "--no-deps", "--wait", "db")
    assert sql("SELECT count(*) FROM topics WHERE slug='container-volume-check'") == "1"
    cmd("up", "-d", "--wait", "api", "web")
    assert check_url("http://127.0.0.1:8088/api/health")
    # Проверяем запись в media-volume от UID приложения, не ослабляя read_only.
    cmd(
        "exec",
        "-T",
        "api",
        "python",
        "-c",
        "from pathlib import Path; Path('/app/uploads/.ci-persistence').write_text('media-ok')",
    )
    # После повторной сборки/обновления образа пересоздаём приложение, не том БД.
    cmd("build", "api")
    cmd("up", "-d", "--force-recreate", "--wait", "api")
    assert sql("SELECT count(*) FROM topics WHERE slug='container-volume-check'") == "1"
    assert check_url("http://127.0.0.1:8088/api/health")
    cmd(
        "exec",
        "-T",
        "api",
        "python",
        "-c",
        "from pathlib import Path; p=Path('/app/uploads/.ci-persistence'); "
        "assert p.read_text()=='media-ok'; p.unlink()",
    )
    print("OK: non-root, HTTP health, SIGTERM, recreation, rebuilt image, DB and media persistence")


if __name__ == "__main__":
    main()
