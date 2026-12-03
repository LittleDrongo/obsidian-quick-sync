// Quick Sync: сервер синхронизации заметок Obsidian.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"quicksync/internal/api"
	"quicksync/internal/app"
	"quicksync/internal/blob"
	"quicksync/internal/buildinfo"
	"quicksync/internal/config"
	"quicksync/internal/database"
	"quicksync/internal/storage"
	"quicksync/pkg/workpool"
)

func main() {
	build := buildinfo.Snapshot()
	cfgPath := flag.String("cfg", "config.yaml", "путь к конфигу")
	flag.Parse()

	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))

	cfg, err := config.Load(*cfgPath)
	must(err, "конфиг")
	slog.Info("quicksync: старт",
		"version", build.Version,
		"commit", build.Short,
		"built", build.BuildTime,
		"addr", cfg.Addr(),
		"driver", cfg.Database.Driver,
	)

	db, err := database.New(cfg.Database.Driver, cfg.Database.DSN, cfg.Database.MaxOpen)
	must(err, "подключение к базе")
	defer func() { _ = db.Close() }()

	must(db.Migrate(), "миграции")
	slog.Info("quicksync: схема готова")

	blobs, err := blob.New(cfg.Storage.BlobsDir)
	must(err, "хранилище блобов")

	repo := storage.New(db.DB)

	// Пул фоновых задач: при SIGTERM workpool перестаёт принимать новые
	// задачи, а Shutdown дожидается уже начатых.
	pool, err := workpool.New(workpool.Options{
		Workers:     2,
		QueueSize:   32,
		ErrorBuffer: 8,
		OnFull:      workpool.OnFullDropNewest,
	})
	must(err, "пул задач")
	go func() {
		for poolErr := range pool.Errors() {
			slog.Warn("quicksync: фоновая задача", "err", poolErr)
		}
	}()

	server, err := api.New(cfg, repo, blobs, build.Version)
	must(err, "api")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	runErr := app.New(cfg, server.Handler(), pool, repo).Run(ctx)

	// workpool сам перехватывает сигнал и закрывает очередь, здесь только
	// дожидаемся выполнения начатых задач перед закрытием базы.
	if err := pool.Shutdown(10 * time.Second); err != nil {
		slog.Warn("quicksync: пул задач не остановился вовремя", "err", err)
	}
	must(runErr, "http-сервер")
	slog.Info("quicksync: остановлен")
}

func must(err error, what string) {
	if err != nil {
		slog.Error("quicksync: ошибка", "what", what, "err", err)
		os.Exit(1)
	}
}
