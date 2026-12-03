# Архитектура

## Принцип

Сервер — «глупое» хранилище. Он не умеет читать заметки, не умеет мержить и не
знает имён файлов (если включено шифрование путей). Всё, что требует понимания
содержимого — сравнение, слияние, определение конфликтов — делает плагин.

Из этого следуют две вещи:

1. Сервер можно потерять, украсть или отдать хостинг-админу — заметки не утекут.
2. Логика синхронизации живёт в одном месте (TS), сервер только принимает и
   отдаёт объекты.

## Компоненты

```
┌──────────────────────────┐        ┌──────────────────────────┐
│ Obsidian (ПК)            │        │ Obsidian (телефон)       │
│ plugin/                  │        │ plugin/                  │
│  watcher → очередь       │        │  watcher → очередь       │
│  hash-кэш                │        │  hash-кэш                │
│  merge (diff3 + union)   │        │  merge                   │
│  crypto (XChaCha20)      │        │  crypto                  │
└────────────┬─────────────┘        └────────────┬─────────────┘
             │  HTTPS, JSON + бинарные блобы    │
             └───────────────┬──────────────────┘
                             ▼
                    ┌─────────────────┐
                    │ nginx / Caddy   │  TLS, vhost sync.example.com
                    └────────┬────────┘
                             ▼ 127.0.0.1:8095
                    ┌─────────────────┐        ┌──────────────┐
                    │ quicksync (Go)  │───────▶│ PostgreSQL 16│
                    │  API + панель   │        │  метаданные  │
                    └────────┬────────┘        └──────────────┘
                             ▼
                    /srv/quicksync/data/blobs/
                    шифртекст, immutable, адресация по SHA-256
```

## Ответственность

| Компонент | Делает | Не делает |
|---|---|---|
| Плагин | читает/пишет vault, считает хэши, шифрует, мержит, показывает журнал | не доверяет серверу |
| Сервер | аккаунты, устройства, квоты, приём/выдача блобов и коммитов, панель | не читает контент, не мержит |
| Postgres | метаданные, коммиты, устройства, аудит | не хранит блобы |
| Диск | блобы (шифртекст) | — |

## Модель данных

```
users        id, email(логин), pass_hash, is_admin, created_at
sessions     id, user_id, expires_at, ip, user_agent
vaults       id, owner_id, name, kdf_params, key_envelope,
             recovery_envelope, quota_bytes, created_at
vault_members  vault_id, user_id, role          -- задел на общий vault
devices      id, user_id, vault_id, name, token_hash, last_seen, revoked_at
invites      id, vault_id, token_hash, expires_at, used_at
commits      id, vault_id, author_device, parent_ids[], manifest_blob,
             stats, bytes_added, created_at
blobs        hash, vault_id, size, stored_at
audit_log    id, user_id, action, meta, created_at
```

Особенности:

- `commits.parent_ids` — массив: обычный коммит имеет одного родителя,
  merge-коммит — двух. Это и есть DAG, как в git.
- `manifest_blob` — ссылка на зашифрованный JSON-манифест в `blobs`.
- `stats` — счётчики для журнала (`files`, `added`, `modified`, `deleted`,
  `conflicts`, `bytes`). Считает клиент, сервер только хранит.
- Отдельной таблицы веток нет: голова vault — коммит, на который нет ссылок
  как на родителя (вычисляется запросом) либо хранится в `vaults.head`.

## Что такое блоб

Один файл vault = один блоб. Имя блоба — SHA-256 **шифртекста**. Одинаковые
файлы в разных версиях дают один блоб (дедупликация), изменённый файл — новый
блоб. В v1 без CDC-чанкинга: файл шифруется целиком.

Манифест — тоже блоб: JSON `{path: {hash, size, mode, mtime}}`, зашифрованный
ключом манифеста.

## Пакеты Go

```
cmd/quicksync/          точка входа: cfg-kit → БД → миграции → workpool → HTTP → shutdown
internal/config/        структура конфига + Load/Validate на cfg-kit
internal/database/      обёртка GORM: sqlite | postgres, миграции
internal/model/         GORM-модели и JSON-типы
internal/auth/          argon2id, токены, UUIDv7
internal/storage/       репозитории (без бизнес-логики)
internal/blob/          файловое хранилище блобов: шардирование, атомарная запись
internal/api/           роутер, middleware, обработчики, long-poll
internal/app/           HTTP-сервер и graceful shutdown
web/                    шаблоны и статика, go:embed
pkg/cfg-kit/            локальная копия пакета конфигурации
pkg/workpool/           локальная копия пакета пула задач
plugin/                 плагин Obsidian (TypeScript, esbuild)
deploy/                 setup-server.sh
```

## Тесты

- `go test ./internal/api` — полный путь: setup → vault → invite → pair →
  блоб → коммит → 409 при устаревшей голове → журнал → отзыв устройства.
- `plugin/test/merge-check.ts` — diff3/union/конфликт, бинарники, пустой предок.
- `plugin/test/e2e-check.ts` — два устройства против живого сервера: общий
  ключ, расхождение головы, union-мерж «Списка книг», чтение результата.


## Запуск и остановка

Схема запуска:

```go
cfg := must(config.Load(*flagCfg))          // cfg-kit, при отсутствии файла создаёт дефолтный
db  := must(database.New(cfg.DB.Driver, cfg.DB.DSN))
must(database.Migrate(ctx, db))
pool := must(workpool.New(workpool.Options{Workers: 4, QueueSize: 64,
        ErrorBuffer: 32, OnFull: workpool.OnFullBlock}))
go drainErrors(pool)
err := app.New(cfg, pool).Run(ctx)          // блокируется до SIGINT/SIGTERM
pool.Shutdown(30 * time.Second)             // дренирует принятые задачи
db.Close()
```

`workpool` даёт одновременно пул воркеров и graceful shutdown: сигнал
перехватывается пулом, `Serve`/`Shutdown` дожидаются выполняющихся задач, новые
задания после сигнала отклоняются с `ErrPoolClosed`. Отдельный пул — под
фоновые задачи (например, пересчёт статистики хранилища), чтобы они не
блокировали HTTP.

## API

```
POST /api/v1/auth/login                 → cookie-сессия (панель)
POST /api/v1/auth/logout
GET  /api/v1/vaults                     → список (панель/плагин)
POST /api/v1/vaults                     → создать vault
POST /api/v1/vaults/{id}/invites        → одноразовая ссылка-приглашение
GET  /api/v1/public/vaults/{id}         → имя, признак ключа (по invite)
GET  /api/v1/public/vaults/{id}/key     → конверт ключа (по invite)
POST /api/v1/pair                       → invite + device_name → device token
GET  /api/v1/vaults/{id}/head           → {commit, manifest} (+long-poll ?wait=25)
GET  /api/v1/vaults/{id}/commits/{cid}  → коммит
POST /api/v1/vaults/{id}/have           → [hash] → чего не хватает
PUT  /api/v1/vaults/{id}/blobs/{hash}   → тело = шифртекст, идемпотентно
GET  /api/v1/vaults/{id}/blobs/{hash}   → шифртекст
POST /api/v1/vaults/{id}/commits        → CAS по parent, 409 при расхождении
GET  /api/v1/vaults/{id}/journal        → страница журнала
GET  /api/v1/vaults/{id}/devices        → устройства хранилища
DELETE /api/v1/vaults/{id}/devices/{did} → отозвать
GET  /healthz                           → для deployctl/nginx
```

Авторизация плагина — `Authorization: Bearer <device token>`, в БД только
SHA-256 токена. Панель — httpOnly cookie.

## Долгие запросы

`GET /head?wait=25` держится открытым до изменения головы или таймаута. Это
даёт «реалтайм» без WebSocket: nginx с `proxy_read_timeout 3600` пропускает
спокойно. На телефоне при сворачивании запрос просто оборвётся — плагин
повторит при следующем открытии.
