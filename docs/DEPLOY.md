# Развёртывание

Сервис — один Go-бинарник: API, веб-панель и встроенные шаблоны. Снаружи нужен
только HTTPS-прокси.

## Требования

- Linux (amd64/arm64), 1–2 ГБ RAM;
- PostgreSQL 14+ (SQLite годится только для разработки);
- nginx или Caddy для TLS;
- домен, указывающий на сервер.

## Сборка

```bash
CGO_ENABLED=0 go build -trimpath -o quicksync ./cmd/quicksync
```

Один бинарник, без внешних ассетов. Версию можно подставить линкером:

```bash
go build -ldflags "-X quicksync/internal/buildinfo.buildVersion=1.0.0" -o quicksync ./cmd/quicksync
```

## База данных

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE quicksync LOGIN PASSWORD 'СГЕНЕРИРОВАТЬ_32_БАЙТА';
CREATE DATABASE quicksync OWNER quicksync;
SQL
```

Схему создаёт GORM при старте (`AutoMigrate`), отдельные миграции запускать
не нужно.

## Конфигурация

`config.yaml` кладётся рядом с бинарником. Если файла нет, сервис создаст его
с дефолтами (sqlite) — для сервера так делать не стоит, лучше взять
[config.example.yaml](../config.example.yaml):

```yaml
server:
  host: 127.0.0.1
  port: 8095
  public_url: https://sync.example.com

database:
  driver: postgres
  dsn: "host=127.0.0.1 port=5432 user=quicksync password=... dbname=quicksync sslmode=disable TimeZone=UTC"
  max_open: 10

storage:
  blobs_dir: data/blobs

limits:
  max_blob_bytes: 209715200
  vault_quota_bytes: 107374182400
```

`public_url` попадает в ссылки-приглашения, поэтому должен быть тем адресом,
по которому плагин реально достучится до сервера.

## nginx и TLS

```nginx
upstream quicksync_app {
    server 127.0.0.1:8095;
    keepalive 16;
}

server {
    listen 80;
    listen [::]:80;
    server_name sync.example.com;

    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name sync.example.com;
    server_tokens off;

    client_max_body_size 220m;
    client_body_timeout 300s;

    ssl_certificate     /etc/letsencrypt/live/sync.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/sync.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_tickets off;
    add_header Strict-Transport-Security "max-age=63072000" always;

    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }

    location / {
        proxy_pass http://quicksync_app;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;

        # long-poll держит запрос до 25 секунд, буферизация мешает и блобам
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
        proxy_request_buffering off;
    }
}
```

Сертификат:

```bash
sudo certbot certonly --webroot -w /var/www/acme -d sync.example.com
```

Готовый скрипт для Debian/Ubuntu-подобной системы — [`deploy/setup-server.sh`](../deploy/setup-server.sh).
Он создаёт роль и базу, пишет `config.yaml`, добавляет vhost и выпускает
сертификат:

```bash
sudo DOMAIN=sync.example.com APP_DIR=/srv/quicksync bash deploy/setup-server.sh
```

## Docker (альтернатива systemd)

```bash
docker build -t quicksync:latest .
docker run -d --name quicksync \
  --restart unless-stopped \
  --network host \
  -v /srv/quicksync:/app \
  -w /app \
  quicksync:latest -cfg config.yaml
```

`--network host` нужен, чтобы сервис видел PostgreSQL на `127.0.0.1` и слушал
только локальный порт.

## systemd (альтернатива Docker)

```ini
[Unit]
Description=Quick Sync
After=network.target postgresql.service

[Service]
Type=simple
User=quicksync
WorkingDirectory=/srv/quicksync
ExecStart=/srv/quicksync/quicksync -cfg config.yaml
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

## Бэкапы

Блобы — уже шифртекст, их можно хранить где угодно. Минимум:

```bash
pg_dump -U quicksync quicksync | gzip > /backup/quicksync-$(date +%F).sql.gz
restic backup /srv/quicksync/data /backup
```

Бэкап, который не восстанавливали, бэкапом не считается: раз в пару месяцев
разворачивайте копию на чистой машине.

## Обновление

1. Собрать новый бинарник.
2. Заменить файл, перезапустить сервис (`systemctl restart quicksync` или
   `docker restart quicksync`).
3. Проверить `curl https://sync.example.com/healthz`.

Схема БД обновляется сама при старте. Откат — вернуть предыдущий бинарник.

## Диагностика

| Симптом | Что смотреть |
|---|---|
| 502 от прокси | слушает ли процесс `127.0.0.1:8095`, логи сервиса |
| падает на старте | чаще всего DSN: `psql` с тем же DSN из конфига |
| `permission denied` на блобах | владелец каталога `data/blobs` |
| плагин не подключается | `public_url`, сертификат, доступность `/healthz` |
