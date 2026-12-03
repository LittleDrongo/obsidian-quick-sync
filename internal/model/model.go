// Package model содержит GORM-модели Quick Sync.
package model

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"time"
)

// StringList — JSON-массив строк в текстовой колонке (родители коммита).
type StringList []string

// Value реализует driver.Valuer.
func (l StringList) Value() (driver.Value, error) {
	if l == nil {
		return "[]", nil
	}
	data, err := json.Marshal([]string(l))
	if err != nil {
		return nil, err
	}
	return string(data), nil
}

// Scan реализует sql.Scanner.
func (l *StringList) Scan(src any) error {
	if src == nil {
		*l = nil
		return nil
	}
	var data []byte
	switch v := src.(type) {
	case []byte:
		data = v
	case string:
		data = []byte(v)
	default:
		return fmt.Errorf("StringList: unsupported type %T", src)
	}
	return json.Unmarshal(data, (*[]string)(l))
}

// User — аккаунт сервиса.
type User struct {
	ID string `gorm:"primaryKey;size:36"`
	// Колонка исторически называется email, но хранит любой логин:
	// почта больше не обязательна.
	Login     string    `gorm:"uniqueIndex;size:255;column:email;not null"`
	PassHash  string    `gorm:"size:255;not null"`
	IsAdmin   bool      `gorm:"not null;default:false"`
	CreatedAt time.Time `gorm:"autoCreateTime"`
	// QuotaBytes — личный лимит; 0 означает общий лимит из конфига.
	QuotaBytes int64 `gorm:"not null;default:0"`
}

// Session — сессия веб-панели. Хранится хэш токена, не сам токен.
type Session struct {
	ID        string    `gorm:"primaryKey;size:64"`
	UserID    string    `gorm:"index;size:36;not null"`
	ExpiresAt time.Time `gorm:"index"`
	IP        string    `gorm:"size:64"`
	UserAgent string    `gorm:"size:255"`
	CreatedAt time.Time `gorm:"autoCreateTime"`
}

// Vault — хранилище заметок одного пользователя.
type Vault struct {
	ID               string    `gorm:"primaryKey;size:36"`
	OwnerID          string    `gorm:"index;size:36;not null"`
	Name             string    `gorm:"size:255;not null"`
	KDF              string    `gorm:"type:text"`
	KeyEnvelope      string    `gorm:"type:text"`
	RecoveryEnvelope string    `gorm:"type:text"`
	HeadCommit       string    `gorm:"size:36"`
	QuotaBytes       int64     `gorm:"not null;default:0"`
	CreatedAt        time.Time `gorm:"autoCreateTime"`
}

// VaultMember — доступ пользователя к хранилищу (задел на общий vault).
type VaultMember struct {
	VaultID string `gorm:"primaryKey;size:36"`
	UserID  string `gorm:"primaryKey;size:36"`
	Role    string `gorm:"size:16;not null;default:owner"`
}

// Device — спаренное устройство (плагин Obsidian).
type Device struct {
	ID        string     `gorm:"primaryKey;size:36"`
	UserID    string     `gorm:"index;size:36;not null"`
	VaultID   string     `gorm:"index;size:36;not null"`
	Name      string     `gorm:"size:100"`
	TokenHash string     `gorm:"uniqueIndex;size:64;not null"`
	LastSeen  time.Time  `gorm:"autoUpdateTime"`
	RevokedAt *time.Time `gorm:"index"`
	CreatedAt time.Time  `gorm:"autoCreateTime"`
}

// Invite — одноразовая ссылка-приглашение для спаривания.
type Invite struct {
	ID        string     `gorm:"primaryKey;size:36"`
	VaultID   string     `gorm:"index;size:36;not null"`
	TokenHash string     `gorm:"uniqueIndex;size:64;not null"`
	ExpiresAt time.Time  `gorm:"index"`
	UsedAt    *time.Time
	CreatedAt time.Time `gorm:"autoCreateTime"`
}

// Commit — снимок vault: манифест + родители.
type Commit struct {
	ID           string     `gorm:"primaryKey;size:36"`
	VaultID      string     `gorm:"index:idx_vault_created,priority:1;size:36;not null"`
	AuthorDevice string     `gorm:"size:36"`
	Parents      StringList `gorm:"type:text"`
	Manifest     string     `gorm:"size:64;not null"`
	Stats        string     `gorm:"type:text"`
	BytesAdded   int64      `gorm:"not null;default:0"`
	CreatedAt    time.Time  `gorm:"index:idx_vault_created,priority:2;autoCreateTime"`
}

// Blob — шифртекст файла или манифеста. Ключ составной: хранилище + хэш.
type Blob struct {
	VaultID   string    `gorm:"primaryKey;size:36"`
	Hash      string    `gorm:"primaryKey;size:64"`
	Size      int64     `gorm:"not null;default:0"`
	CreatedAt time.Time `gorm:"autoCreateTime"`
}

// AuditLog — журнал действий.
type AuditLog struct {
	ID        int64     `gorm:"primaryKey;autoIncrement"`
	UserID    string    `gorm:"index;size:36"`
	Action    string    `gorm:"size:64;not null"`
	Meta      string    `gorm:"type:text"`
	CreatedAt time.Time `gorm:"autoCreateTime"`
}

// All возвращает список моделей для AutoMigrate.
func All() []any {
	return []any{
		&User{},
		&Session{},
		&Vault{},
		&VaultMember{},
		&Device{},
		&Invite{},
		&Commit{},
		&Blob{},
		&AuditLog{},
	}
}
