#!/usr/bin/env bash
# Первичная настройка сервера для Quick Sync (Debian/Ubuntu-подобные).
#
#   sudo DOMAIN=sync.example.com APP_DIR=/srv/quicksync bash deploy/setup-server.sh
#
# Переменные:
#   DOMAIN        — домен, под который выпускается сертификат (обязателен)
#   APP_DIR       — каталог приложения (по умолчанию /srv/quicksync)
#   APP_USER      — владелец каталога (по умолчанию пользователь из sudo)
#   DB_NAME/DB_USER — база и роль (по умолчанию quicksync)
#   PORT          — порт приложения за прокси (по умолчанию 8095)
#   NGINX_CONF    — путь к vhost (по умолчанию /etc/nginx/conf.d/quicksync.conf)
#   ACME_ROOT     — webroot для certbot (по умолчанию /var/www/acme)
#   RELOAD_CMD    — команда перезагрузки прокси (по умолчанию nginx -s reload)
#
# Скрипт идемпотентен: повторный запуск не ломает существующие настройки.

set -euo pipefail

DOMAIN="${DOMAIN:-}"
APP_DIR="${APP_DIR:-/srv/quicksync}"
APP_USER="${APP_USER:-${SUDO_USER:-}}"
DB_NAME="${DB_NAME:-quicksync}"
DB_USER="${DB_USER:-quicksync}"
PORT="${PORT:-8095}"
NGINX_CONF="${NGINX_CONF:-/etc/nginx/conf.d/quicksync.conf}"
ACME_ROOT="${ACME_ROOT:-/var/www/acme}"
RELOAD_CMD="${RELOAD_CMD:-nginx -s reload}"

log() { printf '\n== %s\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  echo "нужен root: sudo DOMAIN=<домен> bash $0" >&2
  exit 1
fi
if [[ -z "$DOMAIN" ]]; then
  echo "не задан DOMAIN — укажите домен, например: sudo DOMAIN=sync.example.com bash $0" >&2
  exit 1
fi
if [[ -z "$APP_USER" ]]; then
  echo "не удалось определить APP_USER — задайте его явно" >&2
  exit 1
fi

log "1/4 PostgreSQL"
DB_PASS=""
if [[ -f "$APP_DIR/config.yaml" ]]; then
  DB_PASS="$(grep -oP 'password=\K[^ ]+' "$APP_DIR/config.yaml" 2>/dev/null | head -1 || true)"
fi
if [[ -z "$DB_PASS" ]]; then
  DB_PASS="$(openssl rand -hex 24)"
fi

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}';"
else
  sudo -u postgres psql -c "ALTER ROLE ${DB_USER} WITH LOGIN PASSWORD '${DB_PASS}';"
fi

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"
fi

log "2/4 каталог и конфиг"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
cat > "$APP_DIR/config.yaml" <<YAML
server:
  host: 127.0.0.1
  port: ${PORT}
  public_url: https://${DOMAIN}

database:
  driver: postgres
  dsn: "host=127.0.0.1 port=5432 user=${DB_USER} password=${DB_PASS} dbname=${DB_NAME} sslmode=disable TimeZone=UTC"
  max_open: 10

storage:
  blobs_dir: data/blobs

limits:
  max_blob_bytes: 209715200
  vault_quota_bytes: 107374182400

auth:
  session_ttl_hours: 720
  invite_ttl_min: 15
YAML
chown "$APP_USER:$APP_USER" "$APP_DIR/config.yaml"
chmod 600 "$APP_DIR/config.yaml"

log "3/4 сертификат"
# Сначала только HTTP-заглушка: иначе прокси не примет конфиг с ещё не выпущенным сертификатом.
if [[ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]]; then
  cat > "$NGINX_CONF" <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location ^~ /.well-known/acme-challenge/ { root ${ACME_ROOT}; }
    location / { return 503; }
}
NGINX
  nginx -t
  $RELOAD_CMD

  certbot certonly --webroot -w "$ACME_ROOT" -d "$DOMAIN" -n --agree-tos --keep-until-expiring
else
  echo "сертификат уже есть"
fi

log "4/4 прокси"
cat > "$NGINX_CONF" <<NGINX
# Quick Sync -> 127.0.0.1:${PORT}
upstream quicksync_app {
    server 127.0.0.1:${PORT};
    keepalive 16;
}

server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location ^~ /.well-known/acme-challenge/ { root ${ACME_ROOT}; }
    location / { return 301 https://\$host\$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name ${DOMAIN};
    server_tokens off;

    # блоб до 200 МБ плюс запас на заголовки
    client_max_body_size 220m;
    client_body_timeout 300s;

    ssl_certificate     /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers 'ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305';
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_tickets off;
    add_header Strict-Transport-Security "max-age=63072000" always;

    location ^~ /.well-known/acme-challenge/ { root ${ACME_ROOT}; }

    location / {
        proxy_pass http://quicksync_app;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;

        # long-poll живёт до 25 секунд, буферизация мешает и блобам
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
        proxy_request_buffering off;
    }
}
NGINX

nginx -t
$RELOAD_CMD

log "готово"
cat <<INFO

Проверка:
  curl -sS https://${DOMAIN}/healthz

Дальше: собрать и запустить сервис (см. docs/DEPLOY.md), затем открыть
https://${DOMAIN}/setup и создать администратора.

INFO
