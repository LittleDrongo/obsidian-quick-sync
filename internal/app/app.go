// Package app поднимает HTTP-сервер и корректно его останавливает.
package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"quicksync/internal/config"
	"quicksync/internal/storage"
	"quicksync/pkg/workpool"
)

// App связывает HTTP-сервер, пул фоновых задач и репозиторий.
type App struct {
	cfg     *config.Config
	handler http.Handler
	pool    *workpool.Pool
	repo    *storage.Repo
}

// New создаёт приложение.
func New(cfg *config.Config, handler http.Handler, pool *workpool.Pool, repo *storage.Repo) *App {
	return &App{cfg: cfg, handler: handler, pool: pool, repo: repo}
}

// Run работает до отмены контекста, затем дренирует пул и гасит сервер.
// WriteTimeout не задаём: long-poll держит запрос до 30 секунд, а загрузка
// блобов может идти долго.
func (a *App) Run(ctx context.Context) error {
	server := &http.Server{
		Addr:              a.cfg.Addr(),
		Handler:           a.handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- fmt.Errorf("listen %s: %w", a.cfg.Addr(), err)
		}
	}()

	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			if err := server.Shutdown(shutdownCtx); err != nil {
				return err
			}
			return nil

		case err := <-errCh:
			return err

		case <-ticker.C:
			// Чистка истёкших сессий — через пул, чтобы при остановке
			// сервиса не оборвать работу на середине.
			_ = a.pool.Submit(func(ctx context.Context) error {
				return a.repo.PurgeSessions(ctx)
			}, workpool.JobOptions{Context: context.Background()})
		}
	}
}
