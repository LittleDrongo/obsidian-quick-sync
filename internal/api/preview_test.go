package api

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"quicksync/internal/model"
)

// TestRenderPreviews собирает страницы панели в .tmp/preview, чтобы их можно
// было открыть в браузере или снять скриншот. Запуск: PREVIEW=1 go test.
func TestRenderPreviews(t *testing.T) {
	if os.Getenv("PREVIEW") == "" {
		t.Skip("PREVIEW=1 — отрендерить страницы панели в .tmp/preview")
	}

	templates, err := loadTemplates()
	if err != nil {
		t.Fatalf("шаблоны: %v", err)
	}
	css, err := os.ReadFile(filepath.Join("..", "..", "web", "static", "style.css"))
	if err != nil {
		t.Fatalf("стили: %v", err)
	}
	js, err := os.ReadFile(filepath.Join("..", "..", "web", "static", "panel.js"))
	if err != nil {
		t.Fatalf("скрипт: %v", err)
	}

	dir := filepath.Join("..", "..", ".tmp", "preview")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("каталог: %v", err)
	}

	user := &model.User{ID: "u1", Login: "little-drongo@outlook.com", IsAdmin: true}
	data := pageData{
		Title:      "Админка",
		Version:    "0.7.0",
		User:       user,
		AdminTotal: "48.8 ГБ",
		Quota:      "100 ГБ",
		AdminUsers: []adminUserRow{
			{
				ID: "1", Login: "little-drongo@outlook.com", IsAdmin: true,
				Created: "01.12.2026", CreatedISO: "2026-12-01T10:15:00+03:00", Used: "10.1 МБ", Quota: "100 ГБ",
				QuotaBytes: 100 << 30, QuotaGB: 100, QuotaText: "100", Percent: 0,
			},
			{
				ID: "2", Login: "anna", Created: "02.12.2026", CreatedISO: "2026-12-02T18:40:00+03:00",
				Used: "48.7 ГБ", Quota: "50 ГБ", QuotaGB: 50, QuotaText: "50", Percent: 97,
			},
			{
				ID: "3", Login: "guest", Created: "03.12.2026", CreatedISO: "2026-12-03T09:05:00+03:00",
				Used: "0 B", Quota: "100 ГБ", QuotaGB: 100, QuotaText: "100", Percent: 0,
			},
		},
	}

	pages := map[string]pageData{
		"admin.html": data,
		"dashboard.html": {
			Title: "Хранилища", Version: "0.7.0", User: user,
			TotalUsed: "10.1 МБ", Quota: "100 ГБ",
			Vaults: []vaultCard{
				{ID: "1", Name: "Заметки", HeadShort: "f923b9ef", Used: "10.1 МБ", Created: "01.12.2026"},
				{ID: "2", Name: "Работа", HeadShort: "нет коммитов", Used: "0 B", Created: "03.12.2026"},
			},
		},
		"vault.html": {
			Title: "Заметки", Version: "0.7.0", User: user,
			Vault:         &model.Vault{ID: "1", Name: "Заметки", HeadCommit: "f923b9ef-5375-48ed-b33c-b2c69ef39cb1"},
			InviteBlocked: true,
			UsedBytes:     "10.1 МБ", TotalUsed: "10.1 МБ", Quota: "100 ГБ",
			Devices: []model.Device{
				{ID: "d1", Name: "PC · Windows", CreatedAt: time.Now()},
				{ID: "d2", Name: "Телефон", CreatedAt: time.Now()},
			},
			Commits: []commitView{
				{Device: "PC · Windows", Created: "03.12, 13:15", CreatedISO: "2026-12-03T13:15:00+03:00", Files: 120, Added: 3, Modified: 2, Deleted: 1, Bytes: "12 КБ"},
			},
		},
	}

	for page, body := range pages {
		var buf bytes.Buffer
		if err := templates[page].ExecuteTemplate(&buf, "base.html", body); err != nil {
			t.Fatalf("рендер %s: %v", page, err)
		}
		html := strings.Replace(
			buf.String(),
			`<link rel="stylesheet" href="/static/style.css">`,
			"<style>\n"+string(css)+"\n</style>",
			1,
		)
		html = strings.Replace(
			html,
			`<script src="/static/panel.js" defer></script>`,
			"<script>\n"+string(js)+"\n</script>",
			1,
		)
		target := filepath.Join(dir, page)
		if err := os.WriteFile(target, []byte(html), 0o644); err != nil {
			t.Fatalf("запись %s: %v", page, err)
		}
		t.Logf("готово: %s", target)
	}
}
