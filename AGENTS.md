# Правила разработки

Короткий свод договорённостей по репозиторию. Соблюдать при каждом изменении.

## Раскладка

```
manifest.json      манифест плагина; читается каталогом Obsidian, поэтому лежит в корне
cmd/quicksync/     точка входа сервера
internal/          api, storage, crypto-независимая часть, blob, config
web/               шаблоны и статика панели (go:embed)
plugin/            плагин Obsidian: src/, test/, scripts/
docs/              архитектура, протокол, безопасность, деплой
pkg/               локальные копии небольших пакетов (cfg-kit, workpool)
deploy/            скрипт первичной настройки сервера
```

`plugin/manifest.json` — генерируемая копия корневого манифеста (её делает
сборка), в git не попадает. Править нужно только корневой.

## Проверки перед коммитом

```bash
go build ./... && go vet ./... && go test ./internal/...
nilaway -exclude-pkgs quicksync/plugin ./...   # plugin/node_modules — сторонний Go-код npm-пакета
cd plugin && npm run typecheck && npm run lint && npm run test:merge && npm run test:sync && npm run test:pair
node scripts/check-i18n.mjs      # из plugin/
```

Сквозная проверка протокола против запущенного сервера —
`plugin/test/e2e-check.ts` (собирается esbuild, запускается node; см. README).

## Обновление после правок

1. **Серверный код** (`cmd/`, `internal/`, `web/`) — собрать и выкатить на
   сервер (см. `docs/DEPLOY.md`). Не оставлять рабочую инсталляцию на старой
   версии.
2. **Плагин** (`plugin/src/`, `plugin/styles.css`, `plugin/manifest.json`) —
   пересобрать и скопировать `main.js`, `manifest.json`, `styles.css` в
   `<vault>/.obsidian/plugins/quick-sync/`.
3. Обе части локально собирает `scripts/release.ps1` (нужен `-Vault` или
   переменная окружения `QUICKSYNC_VAULT`).
4. Тег релиза — ровно `X.Y.Z`, без префикса `v`: Obsidian качает `main.js`
   из `releases/download/<version>/`, где версия взята из `manifest.json`.
   После `bump-version.mjs` ставьте тег сами: `git tag 0.7.1 && git push
   origin 0.7.1` — `.github/workflows/release.yml` соберёт плагин и сделает
   релиз. `deployctl release` ставит `v0.7.1`, и такой релиз Obsidian не
   находит: обновление плагина падает с «Не удалось обновить».

Obsidian читает плагины при старте, поэтому после копирования нужно нажать
Ctrl+R в приложении — файлы на диске уже новые.

## Что нельзя коммитить

- `config.yaml` (DSN с паролем), `data/`, `*.db`;
- `config_deploy.yaml` — локальная конфигурация доставки;
- `plugin/data.json` внутри vault — там мастер-ключ устройства;
- токены и пароли в выводе команд: не печатать целиком.

## Кодировки и Windows PowerShell

В Windows PowerShell 5.1 файлы по умолчанию читаются как cp1251 — из-за этого
уже был испорчен `manifest.json` (BOM + двойная перекодировка), после чего
Obsidian перестал видеть плагин.

- Не править JSON/TS через `Get-Content | ConvertFrom-Json | Set-Content`.
  Для JSON используйте `node -e` или `plugin/scripts/bump-version.mjs`.
- `.ps1` с кириллицей хранить в UTF-8 **с BOM**.
- После установки плагина проверять, что в `manifest.json` нет BOM:
  `release.ps1` делает это сам и падает при нарушении.

## Стиль

- Комментарии и тексты интерфейса — по-русски, без канцелярита.
- Комментарий объясняет «почему», а не «что».
- Ошибка говорит пользователю, что делать, а не код ошибки.
- Новые строки интерфейса добавлять в `plugin/src/i18n.ts` сразу на трёх
  языках (ru/en/zh), иначе `check-i18n.mjs` упадёт.
