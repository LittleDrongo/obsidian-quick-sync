# Quick Sync

Синхронизация заметок Obsidian через собственный сервер. Сквозное шифрование:
сервер хранит только шифртекст и не может прочитать содержимое. Слияние —
трёхстороннее, как в git, с сохранением конфликтных копий.

## Из чего состоит

| Часть | Технологии | Где лежит |
|---|---|---|
| Плагин Obsidian | TypeScript, esbuild, `@noble/ciphers`, `hash-wasm`, `node-diff3` | `plugin/` |
| Сервер | Go, GORM (Postgres/SQLite), `net/http` | `cmd/`, `internal/` |
| Веб-панель | Go `html/template`, вшита в бинарник | `web/` |
| Документация | Markdown | `docs/` |

## Как это работает

1. Плагин считает SHA-256 каждого файла и шифрует содержимое на устройстве.
2. Сервер принимает блобы (шифртекст) и коммиты (снимок vault).
3. При расхождении версий плагин делает трёхсторонний мерж: чистый diff3,
   union для вставок, конфликтная копия файла для настоящих конфликтов.
4. Пароль хранилища не покидает устройство; сервер видит только конверт ключа.

Подробности: [архитектура](docs/ARCHITECTURE.md), [синхронизация и мерж](docs/SYNC.md),
[безопасность](docs/SECURITY.md).

## Стек

| Задача | Решение |
|---|---|
| Конфигурация | `pkg/cfg-kit` — небольшой YAML-конфиг с валидацией и комментариями |
| Graceful shutdown, пул задач | `pkg/workpool` |
| БД | `gorm.io/gorm` + `gorm.io/driver/postgres` + `github.com/glebarez/sqlite` |
| Метаданные сборки | `internal/buildinfo` (переопределяются линкером) |

Только два драйвера БД: `sqlite` и `postgres`. MySQL и Oracle не подключаем.

## Сервер

```bash
go build ./cmd/quicksync
./quicksync -cfg config.yaml
```

Без конфига создаётся sqlite-база и `config.yaml` с дефолтами — удобно для
локальной разработки. Для сервера есть [config.example.yaml](config.example.yaml)
и [инструкция по развёртыванию](docs/DEPLOY.md).

Быстрая проверка:

```bash
curl -sS http://127.0.0.1:8095/healthz
```

## Плагин

```bash
cd plugin
npm install
npm run build      # соберёт main.js
npm run typecheck
npm run test:merge
```

Установка в vault: скопировать `main.js`, `manifest.json`, `styles.css` в
`<vault>/.obsidian/plugins/quick-sync/`, затем включить «Quick Sync» в настройках
Obsidian. Подробнее, включая телефон, — [docs/INSTALL.md](docs/INSTALL.md).

Интерфейс переведён на русский, английский и китайский. Язык по умолчанию —
«Авто» (как в Obsidian), можно зафиксировать в настройках плагина.

Дальше: панель → создать хранилище → «Создать ссылку» → в Obsidian настройки
Quick Sync → «Связать с хранилищем» → вставить ссылку и задать пароль.

## Тесты

```bash
go test ./internal/...             # API: спаривание, коммиты, 409, отзыв
cd plugin && npm run test:merge    # diff3/union/конфликт, бинарники
node scripts/check-i18n.mjs        # словари ru/en/zh
```

Сквозная проверка протокола против живого сервера (спаривание, шифрование,
конфликт головы, union-мерж двух устройств):

```bash
cd plugin
npx esbuild test/e2e-check.ts --bundle --platform=node --format=esm --outfile=.tmp/e2e.mjs
QS_URL=http://127.0.0.1:8095 node .tmp/e2e.mjs
```

## Приватность

Плагин не собирает телеметрию и не обращается ни к кому, кроме сервера, который
вы указали при подключении. На устройстве в
`.obsidian/plugins/quick-sync/data.json` лежат токен устройства и мастер-ключ
хранилища; на сервер уходят только шифртекст, конверт ключа и метаданные
(размеры, время). Пароль хранилища не покидает устройство.

## Документация

- [Архитектура](docs/ARCHITECTURE.md)
- [Установка плагина на ПК и телефон](docs/INSTALL.md)
- [Синхронизация и мерж](docs/SYNC.md)
- [Безопасность](docs/SECURITY.md)
- [Развёртывание](docs/DEPLOY.md)
- [Решения](docs/DECISIONS.md)
- [План](docs/ROADMAP.md)

## Лицензия

MIT — см. [LICENSE](LICENSE).
