# ЛР8 — наблюдаемость

Отдельная ВМ `devops-labs`, приложение `/opt/postik/lr7-staging`, порт 8088.
Мониторинг — отдельный Compose-проект, подключён к существующей сети
`postik_lr7_staging_web_net`. Не применять к рабочему homelab.

## Метрики и журналы

API `/metrics` доступен внутри Docker-сети, не через внешний Nginx.
`postik_http_requests_total` (метод, шаблон маршрута, статус),
`postik_http_request_duration_seconds` (гистограмма),
`postik_database_up`, `postik_published_posts` (NaN при сбое БД).
Prometheus `up` показывает доступность сборщика; Blackbox `probe_success`
проверяет полный HTTP-путь через web и БД. Метрики рассчитаны на один процесс API.
JSON-записи stdout содержат timestamp, level, event, method, route, status,
result, request_id, duration_ms. Входной Request ID не принимается на доверии.
Не записываются тела, query, реальные параметры маршрутов, cookies, headers,
текст исключений. Uvicorn access-log выключен при штатном запуске, Nginx access-log
выключен, уровень error-log повышен до crit. Это не гарантия отсутствия секретов
в произвольных сторонних журналах или при ручном запуске с debug.

## Установка мониторинга (после обновления приложения)

Скопировать `monitoring/` в `/opt/postik/lr8-monitoring` на ВМ. В каталоге
создать `.env` с `GRAFANA_ADMIN_PASSWORD` (случайный, не коммитить), chmod 600.
Проверить существование сети `docker network inspect postik_lr7_staging_web_net`.
Выполнить `sudo docker compose config -q`, `sudo docker compose pull`, затем:

```sh
sudo docker compose run --rm --no-deps --entrypoint /bin/promtool prometheus check config /etc/prometheus/prometheus.yml
sudo docker compose up -d
sudo docker compose ps
```

С ноутбука: `ssh -N -L 13000:127.0.0.1:3000 -L 19090:127.0.0.1:9090 devops-lab`.
Grafana: http://127.0.0.1:13000, admin и заданный пароль, дашборд Postik — LR8.
Prometheus: http://127.0.0.1:19090/targets и /alerts. Правила видны в интерфейсе,
отправку сообщений через Alertmanager эта конфигурация не реализует.
CPU/RAM/диск — ВМ, не контейнеры. Node Exporter имеет read-only доступ к rootfs,
не предоставлять его порт наружу. Фиксированные версии образов учебные, перед
production требуется обновление/сканирование. Остановить мониторинг: `sudo docker compose stop`.

## Диагностика и восстановление

На ВМ в `/opt/postik/lr7-staging` (не homelab):

```bash
dc=(sudo docker compose --env-file .env --env-file release.env -f compose.yml)
"${dc[@]}" ps -a
"${dc[@]}" logs --since 5m --tail 100 api
curl -i --max-time 8 http://127.0.0.1:8088/api/health
```

Сравнить HTTP probe, `up` и `postik_database_up`: если scrape доступен, но БД
недоступна, проблема в БД/соединении, а не в самом Prometheus. Для имитации
остановить только `db` на лабораторной ВМ, дождаться двух срабатываний правила,
сделать несколько health-запросов и записать время, метрики, request_id и логи.
Восстановить `"${dc[@]}" start db`, дождаться health и погасших alerts.
Если не восстановилось, проверить `logs db`, диск и `ps -a`. Не удалять volumes.

## Итоговый процесс

PR направлять в `lab/lr8`, не в `main`. Эта ветка создаётся от v0.7.0.
CI проверяет PR и push в lab/lr8, образы публикуются только после обязательного
CI на push. Существующий CD на homelab допускает только main и не изменён.
На лабораторную ВМ разворачивать проверенный SHA через Ansible ЛР7 (или штатный
deploy_release.sh после проверки CI). Настроить обязательный gate и review для
lab/lr8 в GitHub; реальные правила защиты не меняются данным патчем.

Сначала развернуть наблюдаемость и сохранить исходные метрики. Затем отдельно
выпустить небольшое функциональное изменение через PR, CI, опубликованный SHA,
развёртывание на ВМ и smoke. Зафиксировать состояние до/после. После реального
учебного инцидента добавить регрессионную проверку и провести её через CI.
Фактические результаты, времена и скриншоты заполняются после выполнения.

### Функциональное изменение: сортировка по рейтингу

`GET /api/v1/posts?sort=rating` сортирует доступные публикации по сумме
голосов (по убыванию), затем по дате публикации и ID (по убыванию).
Сортировка в SQL выполняется до `limit` и `offset`, скрытые материалы исключены.
Вкладка «По рейтингу» использует ту же последовательность для уже загруженных
публикаций (существующий клиентский каталог ограничен 100 записями).
Серверная пагинация доступна через API; интерфейс пагинации не менялся.
Миграции БД не требуются. Проверки: `make test`, `make quality`,
`make frontend-check`. После выпуска проверить через HTTP `sort=rating`,
открыть вкладку в браузере и сравнить метрики до/после выпуска.
