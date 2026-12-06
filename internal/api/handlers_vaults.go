package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"quicksync/internal/auth"
	"quicksync/internal/model"
)

type vaultDTO struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	HeadCommit string    `json:"head_commit"`
	HasKey     bool      `json:"has_key"`
	UsedBytes  int64     `json:"used_bytes"`
	CreatedAt  time.Time `json:"created_at"`
}

func (s *Server) vaultDTO(r *http.Request, v *model.Vault) vaultDTO {
	used, _ := s.repo.BlobBytes(r.Context(), v.ID)
	return vaultDTO{
		ID:         v.ID,
		Name:       v.Name,
		HeadCommit: v.HeadCommit,
		HasKey:     v.KeyEnvelope != "",
		UsedBytes:  used,
		CreatedAt:  v.CreatedAt,
	}
}

func (s *Server) apiVaults(w http.ResponseWriter, r *http.Request) {
	vaults, err := s.repo.VaultsForUser(r.Context(), userFrom(r.Context()).ID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось прочитать хранилища")
		return
	}
	out := make([]vaultDTO, 0, len(vaults))
	for i := range vaults {
		out = append(out, s.vaultDTO(r, &vaults[i]))
	}
	s.json(w, http.StatusOK, map[string]any{"vaults": out})
}

func (s *Server) apiVaultCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	name := req.Name
	if name == "" {
		name = "Моё хранилище"
	}
	vault := &model.Vault{
		ID:      auth.NewID(),
		OwnerID: userFrom(r.Context()).ID,
		Name:    truncate(name, 200),
	}
	if err := s.repo.CreateVault(r.Context(), vault); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось создать хранилище")
		return
	}
	s.repo.Audit(r.Context(), vault.OwnerID, "vault_create", vault.ID)
	s.json(w, http.StatusCreated, map[string]any{"vault": s.vaultDTO(r, vault)})
}

func (s *Server) apiVault(w http.ResponseWriter, r *http.Request) {
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	s.json(w, http.StatusOK, map[string]any{"vault": s.vaultDTO(r, vault)})
}

// apiVaultUpdate переименовывает хранилище. Менять может только владелец.
func (s *Server) apiVaultUpdate(w http.ResponseWriter, r *http.Request) {
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	user := userFrom(r.Context())
	if vault.OwnerID != user.ID {
		s.fail(w, http.StatusForbidden, "переименовать хранилище может только владелец")
		return
	}

	var req struct {
		Name string `json:"name"`
	}
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 200 {
		s.fail(w, http.StatusBadRequest, "имя должно быть от 1 до 200 символов")
		return
	}
	if err := s.repo.RenameVault(r.Context(), vault.ID, name); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось переименовать хранилище")
		return
	}
	s.repo.Audit(r.Context(), user.ID, "vault_rename", vault.ID)
	vault.Name = name
	s.json(w, http.StatusOK, map[string]any{"vault": s.vaultDTO(r, vault)})
}

// apiVaultDelete удаляет хранилище вместе с данными. Только владелец.
func (s *Server) apiVaultDelete(w http.ResponseWriter, r *http.Request) {
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	user := userFrom(r.Context())
	if vault.OwnerID != user.ID {
		s.fail(w, http.StatusForbidden, "удалить хранилище может только владелец")
		return
	}

	hashes, err := s.repo.DeleteVault(r.Context(), vault.ID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось удалить хранилище")
		return
	}
	for _, hash := range hashes {
		_ = s.blobs.Delete(hash)
	}
	s.repo.Audit(r.Context(), user.ID, "vault_delete", vault.ID)
	s.json(w, http.StatusOK, map[string]any{
		"ok":            true,
		"deleted_blobs": len(hashes),
	})
}

// apiVaultUsage отдаёт расход хранилища и общий расход владельца.
func (s *Server) apiVaultUsage(w http.ResponseWriter, r *http.Request) {
	vault, err := s.repo.VaultByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	used, err := s.repo.BlobBytes(r.Context(), vault.ID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось посчитать объём")
		return
	}
	ownerUsed, err := s.repo.UserBlobBytes(r.Context(), vault.OwnerID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось посчитать объём")
		return
	}
	owner, _ := s.repo.UserByID(r.Context(), vault.OwnerID)
	s.json(w, http.StatusOK, map[string]any{
		"vault_id":         vault.ID,
		"used_bytes":       used,
		"owner_used_bytes": ownerUsed,
		"quota_bytes":      s.userQuota(owner),
	})
}

func (s *Server) apiInviteCreate(w http.ResponseWriter, r *http.Request) {
	// Доступ уже проверил asVaultReader: либо устройство этого хранилища,
	// либо пользователь-участник.
	vault, err := s.repo.VaultByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	token := auth.RandomToken(24)
	invite := &model.Invite{
		ID:        auth.NewID(),
		VaultID:   vault.ID,
		TokenHash: hashToken(token),
		ExpiresAt: time.Now().UTC().Add(s.cfg.InviteTTL()),
	}
	if err := s.repo.CreateInvite(r.Context(), invite); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось создать приглашение")
		return
	}
	s.repo.Audit(r.Context(), vault.OwnerID, "invite_create", vault.ID)
	s.json(w, http.StatusCreated, map[string]any{
		"token":      token,
		"url":        s.cfg.Server.PublicURL + "/pair?v=" + vault.ID + "&t=" + token,
		"expires_at": invite.ExpiresAt,
	})
}

func (s *Server) apiDevices(w http.ResponseWriter, r *http.Request) {
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	devices, err := s.repo.ListDevices(r.Context(), vault.ID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось прочитать устройства")
		return
	}
	out := make([]map[string]any, 0, len(devices))
	for i := range devices {
		d := &devices[i]
		out = append(out, map[string]any{
			"id":         d.ID,
			"name":       d.Name,
			"last_seen":  d.LastSeen,
			"created_at": d.CreatedAt,
			"revoked":    d.RevokedAt != nil,
		})
	}
	s.json(w, http.StatusOK, map[string]any{"devices": out})
}

func (s *Server) apiDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	device, err := s.repo.DeviceByID(r.Context(), r.PathValue("did"))
	if err != nil || device.VaultID != vault.ID {
		s.fail(w, http.StatusNotFound, "устройство не найдено")
		return
	}
	if err := s.repo.RevokeDevice(r.Context(), device.ID, time.Now().UTC()); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось отозвать устройство")
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "device_revoke", device.ID)
	s.json(w, http.StatusOK, map[string]bool{"ok": true})
}

// apiDeviceSelfRevoke отзывает устройство его же токеном. Нужен, когда
// спаривание не прошло проверку ключа: фантомная запись иначе останется в панели.
func (s *Server) apiDeviceSelfRevoke(w http.ResponseWriter, r *http.Request) {
	device := deviceFrom(r.Context())
	if err := s.repo.RevokeDevice(r.Context(), device.ID, time.Now().UTC()); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось отозвать устройство")
		return
	}
	s.repo.Audit(r.Context(), device.UserID, "device_revoke_self", device.ID)
	s.json(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) apiJournal(w http.ResponseWriter, r *http.Request) {
	vaultID := r.PathValue("id")
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			limit = n
		}
	}
	var before time.Time
	if raw := r.URL.Query().Get("before"); raw != "" {
		if t, err := time.Parse(time.RFC3339, raw); err == nil {
			before = t
		}
	}
	commits, err := s.repo.ListCommits(r.Context(), vaultID, limit, before)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось прочитать журнал")
		return
	}
	devices, _ := s.repo.ListDevices(r.Context(), vaultID)
	names := make(map[string]string, len(devices))
	for _, d := range devices {
		names[d.ID] = d.Name
	}
	out := make([]commitDTO, 0, len(commits))
	for i := range commits {
		out = append(out, commitToDTO(&commits[i], names))
	}
	s.json(w, http.StatusOK, map[string]any{"commits": out})
}

type commitDTO struct {
	ID         string          `json:"id"`
	VaultID    string          `json:"vault_id"`
	Parents    []string        `json:"parents"`
	Manifest   string          `json:"manifest"`
	Stats      json.RawMessage `json:"stats"`
	BytesAdded int64           `json:"bytes_added"`
	Device     string          `json:"device"`
	CreatedAt  time.Time       `json:"created_at"`
}

func commitToDTO(c *model.Commit, names map[string]string) commitDTO {
	stats := json.RawMessage(c.Stats)
	if len(stats) == 0 || !json.Valid(stats) {
		stats = json.RawMessage("{}")
	}
	device := names[c.AuthorDevice]
	if device == "" {
		device = "неизвестное устройство"
	}
	return commitDTO{
		ID:         c.ID,
		VaultID:    c.VaultID,
		Parents:    c.Parents,
		Manifest:   c.Manifest,
		Stats:      stats,
		BytesAdded: c.BytesAdded,
		Device:     device,
		CreatedAt:  c.CreatedAt,
	}
}
