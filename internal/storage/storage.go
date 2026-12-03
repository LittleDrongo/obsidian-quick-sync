// Package storage — доступ к данным. Без бизнес-логики: только запросы.
package storage

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"

	"quicksync/internal/model"
)

// ErrHeadConflict — голова хранилища изменилась между чтением и записью.
var ErrHeadConflict = errors.New("storage: head commit changed")

// Repo — репозиторий поверх GORM.
type Repo struct {
	db *gorm.DB
}

// New создаёт репозиторий.
func New(db *gorm.DB) *Repo {
	return &Repo{db: db}
}

// DB возвращает исходный *gorm.DB (нужен миграциям и тестам).
func (r *Repo) DB() *gorm.DB { return r.db }

// ---------- пользователи ----------

// CountUsers возвращает число аккаунтов.
func (r *Repo) CountUsers(ctx context.Context) (int64, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&model.User{}).Count(&n).Error
	return n, err
}

// CreateUser создаёт аккаунт.
func (r *Repo) CreateUser(ctx context.Context, u *model.User) error {
	return r.db.WithContext(ctx).Create(u).Error
}

// UserByLogin ищет аккаунт по логину (в колонке email).
func (r *Repo) UserByLogin(ctx context.Context, login string) (*model.User, error) {
	var u model.User
	if err := r.db.WithContext(ctx).Where("email = ?", login).First(&u).Error; err != nil {
		return nil, err
	}
	return &u, nil
}

// UserByID ищет аккаунт по идентификатору.
func (r *Repo) UserByID(ctx context.Context, id string) (*model.User, error) {
	var u model.User
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&u).Error; err != nil {
		return nil, err
	}
	return &u, nil
}

// ListUsers возвращает все аккаунты.
func (r *Repo) ListUsers(ctx context.Context) ([]model.User, error) {
	var users []model.User
	err := r.db.WithContext(ctx).Order("created_at").Find(&users).Error
	return users, err
}

// SetUserQuota задаёт личный лимит пользователя (0 — общий из конфига).
func (r *Repo) SetUserQuota(ctx context.Context, userID string, quota int64) error {
	return r.db.WithContext(ctx).Model(&model.User{}).
		Where("id = ?", userID).Update("quota_bytes", quota).Error
}

// ---------- сессии ----------

// CreateSession сохраняет сессию (id — хэш токена).
func (r *Repo) CreateSession(ctx context.Context, s *model.Session) error {
	return r.db.WithContext(ctx).Create(s).Error
}

// SessionUser возвращает пользователя по действующей сессии.
func (r *Repo) SessionUser(ctx context.Context, id string) (*model.User, error) {
	var s model.Session
	if err := r.db.WithContext(ctx).
		Where("id = ? AND expires_at > ?", id, time.Now().UTC()).
		First(&s).Error; err != nil {
		return nil, err
	}
	return r.UserByID(ctx, s.UserID)
}

// DeleteSession удаляет сессию.
func (r *Repo) DeleteSession(ctx context.Context, id string) error {
	return r.db.WithContext(ctx).Where("id = ?", id).Delete(&model.Session{}).Error
}

// PurgeSessions чистит истёкшие сессии.
func (r *Repo) PurgeSessions(ctx context.Context) error {
	return r.db.WithContext(ctx).
		Where("expires_at <= ?", time.Now().UTC()).
		Delete(&model.Session{}).Error
}

// ---------- хранилища ----------

// CreateVault создаёт хранилище и запись владельца.
func (r *Repo) CreateVault(ctx context.Context, v *model.Vault) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(v).Error; err != nil {
			return err
		}
		return tx.Create(&model.VaultMember{VaultID: v.ID, UserID: v.OwnerID, Role: "owner"}).Error
	})
}

// VaultByID возвращает хранилище.
func (r *Repo) VaultByID(ctx context.Context, id string) (*model.Vault, error) {
	var v model.Vault
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&v).Error; err != nil {
		return nil, err
	}
	return &v, nil
}

// VaultsForUser — хранилища, где пользователь владелец или участник.
func (r *Repo) VaultsForUser(ctx context.Context, userID string) ([]model.Vault, error) {
	var vaults []model.Vault
	err := r.db.WithContext(ctx).
		Where("owner_id = ? OR id IN (?)", userID,
			r.db.Model(&model.VaultMember{}).Select("vault_id").Where("user_id = ?", userID)).
		Order("created_at").Find(&vaults).Error
	return vaults, err
}

// CanAccess сообщает, есть ли у пользователя доступ к хранилищу.
func (r *Repo) CanAccess(ctx context.Context, vaultID, userID string) (bool, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&model.VaultMember{}).
		Where("vault_id = ? AND user_id = ?", vaultID, userID).Count(&n).Error
	return n > 0, err
}

// SetVaultKeys сохраняет параметры KDF и конверты ключей.
func (r *Repo) SetVaultKeys(ctx context.Context, vaultID, kdf, keyEnvelope, recoveryEnvelope string) error {
	updates := map[string]any{"kdf": kdf, "key_envelope": keyEnvelope}
	if recoveryEnvelope != "" {
		updates["recovery_envelope"] = recoveryEnvelope
	}
	return r.db.WithContext(ctx).Model(&model.Vault{}).
		Where("id = ?", vaultID).Updates(updates).Error
}

// SetHead обновляет голову хранилища.
func (r *Repo) SetHead(ctx context.Context, vaultID, commitID string) error {
	return r.db.WithContext(ctx).Model(&model.Vault{}).
		Where("id = ?", vaultID).Update("head_commit", commitID).Error
}

// BlobBytes считает занятое хранилищем место.
func (r *Repo) BlobBytes(ctx context.Context, vaultID string) (int64, error) {
	var total *int64
	err := r.db.WithContext(ctx).Model(&model.Blob{}).
		Where("vault_id = ?", vaultID).
		Select("COALESCE(SUM(size), 0)").Scan(&total).Error
	if err != nil || total == nil {
		return 0, err
	}
	return *total, nil
}

// UserBlobBytes — суммарный объём всех хранилищ пользователя. Общая квота
// считается по этой величине, отдельной квоты на хранилище нет.
func (r *Repo) UserBlobBytes(ctx context.Context, userID string) (int64, error) {
	var total *int64
	err := r.db.WithContext(ctx).Model(&model.Blob{}).
		Joins("JOIN vaults ON vaults.id = blobs.vault_id").
		Where("vaults.owner_id = ?", userID).
		Select("COALESCE(SUM(blobs.size), 0)").Scan(&total).Error
	if err != nil || total == nil {
		return 0, err
	}
	return *total, nil
}

// RenameVault меняет отображаемое имя хранилища.
func (r *Repo) RenameVault(ctx context.Context, vaultID, name string) error {
	return r.db.WithContext(ctx).Model(&model.Vault{}).
		Where("id = ?", vaultID).Update("name", name).Error
}

// DeleteVault удаляет хранилище со всеми данными и возвращает хэши блобов,
// чтобы вызывающий удалил файлы с диска.
func (r *Repo) DeleteVault(ctx context.Context, vaultID string) ([]string, error) {
	var hashes []string
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&model.Blob{}).Where("vault_id = ?", vaultID).
			Pluck("hash", &hashes).Error; err != nil {
			return err
		}
		if err := tx.Where("vault_id = ?", vaultID).Delete(&model.Blob{}).Error; err != nil {
			return err
		}
		if err := tx.Where("vault_id = ?", vaultID).Delete(&model.Commit{}).Error; err != nil {
			return err
		}
		if err := tx.Where("vault_id = ?", vaultID).Delete(&model.Device{}).Error; err != nil {
			return err
		}
		if err := tx.Where("vault_id = ?", vaultID).Delete(&model.Invite{}).Error; err != nil {
			return err
		}
		if err := tx.Where("vault_id = ?", vaultID).Delete(&model.VaultMember{}).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", vaultID).Delete(&model.Vault{}).Error
	})
	return hashes, err
}

// ---------- приглашения ----------

// CreateInvite сохраняет приглашение.
func (r *Repo) CreateInvite(ctx context.Context, i *model.Invite) error {
	return r.db.WithContext(ctx).Create(i).Error
}

// InviteByTokenHash ищет действующее приглашение.
func (r *Repo) InviteByTokenHash(ctx context.Context, hash string) (*model.Invite, error) {
	var i model.Invite
	if err := r.db.WithContext(ctx).
		Where("token_hash = ? AND used_at IS NULL AND expires_at > ?", hash, time.Now().UTC()).
		First(&i).Error; err != nil {
		return nil, err
	}
	return &i, nil
}

// UseInvite помечает приглашение использованным.
func (r *Repo) UseInvite(ctx context.Context, id string, at time.Time) error {
	res := r.db.WithContext(ctx).Model(&model.Invite{}).
		Where("id = ? AND used_at IS NULL", id).Update("used_at", at)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errors.New("storage: invite already used")
	}
	return nil
}

// ---------- устройства ----------

// CreateDevice сохраняет устройство.
func (r *Repo) CreateDevice(ctx context.Context, d *model.Device) error {
	return r.db.WithContext(ctx).Create(d).Error
}

// DeviceByTokenHash находит активное устройство по хэшу токена.
func (r *Repo) DeviceByTokenHash(ctx context.Context, hash string) (*model.Device, error) {
	var d model.Device
	if err := r.db.WithContext(ctx).
		Where("token_hash = ? AND revoked_at IS NULL", hash).
		First(&d).Error; err != nil {
		return nil, err
	}
	return &d, nil
}

// DeviceByID возвращает устройство.
func (r *Repo) DeviceByID(ctx context.Context, id string) (*model.Device, error) {
	var d model.Device
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&d).Error; err != nil {
		return nil, err
	}
	return &d, nil
}

// ListDevices возвращает устройства хранилища.
func (r *Repo) ListDevices(ctx context.Context, vaultID string) ([]model.Device, error) {
	var devices []model.Device
	err := r.db.WithContext(ctx).Where("vault_id = ?", vaultID).
		Order("created_at").Find(&devices).Error
	return devices, err
}

// RevokeDevice отзывает устройство.
func (r *Repo) RevokeDevice(ctx context.Context, id string, at time.Time) error {
	return r.db.WithContext(ctx).Model(&model.Device{}).
		Where("id = ? AND revoked_at IS NULL", id).Update("revoked_at", at).Error
}

// TouchDevice обновляет время последней активности.
func (r *Repo) TouchDevice(ctx context.Context, id string) error {
	return r.db.WithContext(ctx).Model(&model.Device{}).
		Where("id = ?", id).Update("last_seen", time.Now().UTC()).Error
}

// ---------- блобы ----------

// SaveBlob регистрирует блоб в базе.
func (r *Repo) SaveBlob(ctx context.Context, b *model.Blob) error {
	var existing model.Blob
	err := r.db.WithContext(ctx).
		Where("vault_id = ? AND hash = ?", b.VaultID, b.Hash).First(&existing).Error
	if err == nil {
		return nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	return r.db.WithContext(ctx).Create(b).Error
}

// BlobExists сообщает, зарегистрирован ли блоб.
func (r *Repo) BlobExists(ctx context.Context, vaultID, hash string) (bool, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&model.Blob{}).
		Where("vault_id = ? AND hash = ?", vaultID, hash).Count(&n).Error
	return n > 0, err
}

// MissingBlobs возвращает те хэши из списка, которых нет в хранилище.
func (r *Repo) MissingBlobs(ctx context.Context, vaultID string, hashes []string) ([]string, error) {
	missing := make([]string, 0, len(hashes))
	const chunk = 500
	for start := 0; start < len(hashes); start += chunk {
		end := min(start+chunk, len(hashes))
		batch := hashes[start:end]
		var found []string
		err := r.db.WithContext(ctx).Model(&model.Blob{}).
			Where("vault_id = ? AND hash IN ?", vaultID, batch).
			Pluck("hash", &found).Error
		if err != nil {
			return nil, err
		}
		present := make(map[string]bool, len(found))
		for _, h := range found {
			present[h] = true
		}
		for _, h := range batch {
			if !present[h] {
				missing = append(missing, h)
			}
		}
	}
	return missing, nil
}

// ---------- коммиты ----------

// CommitByID возвращает коммит.
func (r *Repo) CommitByID(ctx context.Context, id string) (*model.Commit, error) {
	var c model.Commit
	if err := r.db.WithContext(ctx).Where("id = ?", id).First(&c).Error; err != nil {
		return nil, err
	}
	return &c, nil
}

// CommitExists проверяет наличие коммита.
func (r *Repo) CommitExists(ctx context.Context, id string) (bool, error) {
	var n int64
	err := r.db.WithContext(ctx).Model(&model.Commit{}).
		Where("id = ?", id).Count(&n).Error
	return n > 0, err
}

// CreateCommit атомарно вставляет коммит и двигает голову.
// expectHead — голова, которую клиент видел при чтении. Если она изменилась,
// возвращается ErrHeadConflict.
func (r *Repo) CreateCommit(ctx context.Context, c *model.Commit, expectHead string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&model.Vault{}).
			Where("id = ? AND head_commit = ?", c.VaultID, expectHead).
			Update("head_commit", c.ID)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrHeadConflict
		}
		return tx.Create(c).Error
	})
}

// ListCommits возвращает коммиты хранилища от новых к старым.
func (r *Repo) ListCommits(ctx context.Context, vaultID string, limit int, before time.Time) ([]model.Commit, error) {
	q := r.db.WithContext(ctx).Where("vault_id = ?", vaultID)
	if !before.IsZero() {
		q = q.Where("created_at < ?", before)
	}
	var commits []model.Commit
	err := q.Order("created_at DESC").Limit(limit).Find(&commits).Error
	return commits, err
}

// ---------- аудит ----------

// Audit пишет запись в журнал действий, не ломая основной запрос.
func (r *Repo) Audit(ctx context.Context, userID, action, meta string) {
	_ = r.db.WithContext(ctx).Create(&model.AuditLog{
		UserID: userID, Action: action, Meta: meta,
	}).Error
}
