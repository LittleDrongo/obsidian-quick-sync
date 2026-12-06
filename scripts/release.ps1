# Полное обновление: плагин в vault + сервис на сервере.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release.ps1 -Vault "<путь к vault>"
#
# Путь к vault можно задать переменной окружения QUICKSYNC_VAULT.
# Флаги: -SkipServer, -SkipPlugin, -SkipTests.
#
# ВАЖНО: файл сохранён в UTF-8 с BOM. Windows PowerShell 5.1 без BOM читает
# кириллицу как cp1251. По той же причине здесь нет ConvertFrom-Json +
# Set-Content: такой круг портит JSON и добавляет BOM, после чего Obsidian
# не может прочитать manifest.json. Для правок JSON используйте node.

param(
    [string]$Vault = $env:QUICKSYNC_VAULT,
    [switch]$SkipServer,
    [switch]$SkipPlugin,
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Assert-NoBom([string]$Path) {
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        throw "$Path сохранён с BOM — Obsidian не прочитает JSON. Пересохраните без BOM (node)."
    }
}

if (-not $SkipPlugin) {
    if (-not $Vault) {
        throw "укажите -Vault '<путь к vault>' или переменную окружения QUICKSYNC_VAULT"
    }
    if (-not (Test-Path -LiteralPath $Vault)) {
        throw "vault не найден: $Vault"
    }

    Write-Host '== плагин: проверки и сборка' -ForegroundColor Cyan
    Push-Location plugin
    try {
        npx tsc --noEmit
        node scripts/check-i18n.mjs
        if (-not $SkipTests) {
            npm run --silent test:merge
            npm run --silent test:sync
            npm run --silent test:pair
        }
        node esbuild.config.mjs production
    }
    finally {
        Pop-Location
    }

    $dest = Join-Path $Vault '.obsidian\plugins\quick-sync'
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    Copy-Item -Force 'plugin\main.js', 'plugin\manifest.json', 'plugin\styles.css' -Destination $dest

    # Страховка: манифест должен быть без BOM и разбираться как JSON.
    $manifestPath = Join-Path $dest 'manifest.json'
    Assert-NoBom $manifestPath
    $manifestText = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
    $manifest = $manifestText | ConvertFrom-Json
    if (-not $manifest.id -or -not $manifest.version) {
        throw "manifest.json не разобрался: $manifestText"
    }
    Write-Host "плагин $($manifest.version) установлен в $dest" -ForegroundColor Green
}

if (-not $SkipServer) {
    Write-Host '== сервер: проверки и деплой' -ForegroundColor Cyan
    if (-not $SkipTests) {
        go test ./internal/...
    }
    if (Test-Path 'config_deploy.yaml') {
        deployctl up prod
        if ($LASTEXITCODE -ne 0) {
            throw "deployctl завершился с кодом $LASTEXITCODE"
        }
    }
    else {
        Write-Host 'config_deploy.yaml не найден — сервер не обновлялся (см. docs/DEPLOY.md)' -ForegroundColor Yellow
    }
}

Write-Host ''
Write-Host 'Готово. Перезагрузи Obsidian (Ctrl+R), чтобы плагин применился.' -ForegroundColor Yellow
