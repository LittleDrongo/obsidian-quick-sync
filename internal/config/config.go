// Package config описывает конфигурацию сервиса Quick Sync.
package config

import (
	"errors"
	"fmt"
	"time"

	cfgkit "quicksync/pkg/cfg-kit"
)

// Server — параметры HTTP-сервера.
type Server struct {
	Host      string `yaml:"host" head:"HTTP-сервер" line:"за nginx слушаем только localhost"`
	Port      int    `yaml:"port"`
	PublicURL string `yaml:"public_url" head:"Публичный адрес" line:"нужен для ссылок-приглашений"`
}

// Database — подключение к базе.
type Database struct {
	Driver  string `yaml:"driver" head:"База данных" line:"postgres | sqlite"`
	DSN     string `yaml:"dsn" line:"пример: host=127.0.0.1 port=5432 user=quicksync password=... dbname=quicksync sslmode=disable TimeZone=UTC"`
	MaxOpen int    `yaml:"max_open"`
}

// Storage — где лежат блобы.
type Storage struct {
	BlobsDir string `yaml:"blobs_dir" head:"Хранилище блобов" line:"каталог с шифртекстом"`
}

// Limits — ограничения.
type Limits struct {
	MaxBlobBytes int64 `yaml:"max_blob_bytes" line:"200 МБ на файл"`
	// UserQuotaBytes — общий объём на пользователя, суммарно по всем его
	// хранилищам. Отдельной квоты на хранилище нет.
	UserQuotaBytes int64 `yaml:"user_quota_bytes" line:"100 ГБ на пользователя"`
}

// Auth — параметры сессий панели.
type Auth struct {
	SessionTTLHours int `yaml:"session_ttl_hours"`
	InviteTTLMin    int `yaml:"invite_ttl_min" head:"Приглашения" line:"сколько живёт ссылка-приглашение"`
}

// Config — корневая структура конфига.
type Config struct {
	cfgkit.ConfigKit `yaml:"-"`
	Server           Server   `yaml:"server"`
	Database         Database `yaml:"database"`
	Storage          Storage  `yaml:"storage"`
	Limits           Limits   `yaml:"limits"`
	Auth             Auth     `yaml:"auth"`
}

// Defaults возвращает конфиг по умолчанию: sqlite и локальный каталог,
// чтобы `go run ./cmd/quicksync` работал без подготовки.
func Defaults() Config {
	return Config{
		Server: Server{
			Host:      "127.0.0.1",
			Port:      8095,
			PublicURL: "http://127.0.0.1:8095",
		},
		Database: Database{
			Driver:  "sqlite",
			DSN:     "quicksync.db",
			MaxOpen: 10,
		},
		Storage: Storage{BlobsDir: "data/blobs"},
		Limits: Limits{
			MaxBlobBytes:   200 << 20,
			UserQuotaBytes: 100 << 30,
		},
		Auth: Auth{SessionTTLHours: 720, InviteTTLMin: 15},
	}
}

// Load читает конфиг по пути или создаёт файл с дефолтами.
func Load(path string) (*Config, error) {
	return cfgkit.Load(path, Defaults())
}

// Validate проверяет конфиг. Вызывается cfg-kit при загрузке и сохранении.
func (c *Config) Validate() error {
	if c == nil {
		return errors.New("config is nil")
	}
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("server.port: %d вне диапазона 1..65535", c.Server.Port)
	}
	switch c.Database.Driver {
	case "sqlite", "postgres":
	default:
		return fmt.Errorf("database.driver: %q, ожидается sqlite или postgres", c.Database.Driver)
	}
	if c.Database.DSN == "" {
		return errors.New("database.dsn пуст")
	}
	if c.Storage.BlobsDir == "" {
		return errors.New("storage.blobs_dir пуст")
	}
	if c.Limits.MaxBlobBytes <= 0 {
		return errors.New("limits.max_blob_bytes должен быть > 0")
	}
	if c.Limits.UserQuotaBytes <= 0 {
		return errors.New("limits.user_quota_bytes должен быть > 0")
	}
	if c.Auth.SessionTTLHours <= 0 {
		c.Auth.SessionTTLHours = 720
	}
	if c.Auth.InviteTTLMin <= 0 {
		c.Auth.InviteTTLMin = 15
	}
	return nil
}

// Addr — адрес прослушивания.
func (c *Config) Addr() string {
	return fmt.Sprintf("%s:%d", c.Server.Host, c.Server.Port)
}

// SessionTTL — время жизни сессии панели.
func (c *Config) SessionTTL() time.Duration {
	return time.Duration(c.Auth.SessionTTLHours) * time.Hour
}

// InviteTTL — время жизни ссылки-приглашения.
func (c *Config) InviteTTL() time.Duration {
	return time.Duration(c.Auth.InviteTTLMin) * time.Minute
}
