// Quick Sync: сервер синхронизации заметок Obsidian.
package main

import (
	"context"
	"flag"
	"fmt"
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

	if err := run(*cfgPath, build); err != nil {
		slog.Error("quicksync: ошибка", "err", err)
		os.Exit(1)
	}
	slog.Info("quicksync: остановлен")
}

// run поднимает сервер и работает до отмены контекста. Ошибки возвращаются
// наверх: завершать процесс должен только main, поэтому проверка каждой
// ошибки остаётся в одной ветке с использованием результата.
func run(cfgPath string, build buildinfo.Info) error {
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return fmt.Errorf("конфиг: %w", err)
	}
	slog.Info("quicksync: старт",
		"version", build.Version,
		"commit", build.Short,
		"built", build.BuildTime,
		"addr", cfg.Addr(),
		"driver", cfg.Database.Driver,
	)

	db, err := database.New(cfg.Database.Driver, cfg.Database.DSN, cfg.Database.MaxOpen)
	if err != nil {
		return fmt.Errorf("подключение к базе: %w", err)
	}
	defer func() { _ = db.Close() }()

	if err := db.Migrate(); err != nil {
		return fmt.Errorf("миграции: %w", err)
	}
	slog.Info("quicksync: схема готова")

	blobs, err := blob.New(cfg.Storage.BlobsDir)
	if err != nil {
		return fmt.Errorf("хранилище блобов: %w", err)
	}

	repo := storage.New(db.DB)

	// Пул фоновых задач: при SIGTERM workpool перестаёт принимать новые
	// задачи, а Shutdown дожидается уже начатых.
	pool, err := workpool.New(workpool.Options{
		Workers:     2,
		QueueSize:   32,
		ErrorBuffer: 8,
		OnFull:      workpool.OnFullDropNewest,
	})
	if err != nil {
		return fmt.Errorf("пул задач: %w", err)
	}
	go func() {
		for poolErr := range pool.Errors() {
			slog.Warn("quicksync: фоновая задача", "err", poolErr)
		}
	}()

	server, err := api.New(cfg, repo, blobs, build.Version)
	if err != nil {
		return fmt.Errorf("api: %w", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	runErr := app.New(cfg, server.Handler(), pool, repo).Run(ctx)

	// workpool сам перехватывает сигнал и закрывает очередь, здесь только
	// дожидаемся выполнения начатых задач перед закрытием базы.
	if err := pool.Shutdown(10 * time.Second); err != nil {
		slog.Warn("quicksync: пул задач не остановился вовремя", "err", err)
	}
	if runErr != nil {
		return fmt.Errorf("http-сервер: %w", runErr)
	}
	return nil
}
