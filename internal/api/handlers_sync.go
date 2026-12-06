package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"quicksync/internal/auth"
	"quicksync/internal/blob"
	"quicksync/internal/model"
	"quicksync/internal/storage"
)

// apiVaultPublic отдаёт минимум для формы спаривания: имя и признак ключа.
// Требует действующий invite-токен.
func (s *Server) apiVaultPublic(w http.ResponseWriter, r *http.Request) {
	token := r.URL.Query().Get("t")
	if token == "" {
		s.fail(w, http.StatusBadRequest, "нет токена приглашения")
		return
	}
	invite, err := s.repo.InviteByTokenHash(r.Context(), hashToken(token))
	if err != nil || invite.VaultID != r.PathValue("id") {
		s.fail(w, http.StatusNotFound, "приглашение недействительно или истекло")
		return
	}
	vault, err := s.repo.VaultByID(r.Context(), invite.VaultID)
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	s.json(w, http.StatusOK, map[string]any{
		"vault_id":     vault.ID,
		"name":         vault.Name,
		"has_key":      vault.KeyEnvelope != "",
		"requires_key": s.vaultRequiresKey(r.Context(), vault),
		"kdf":          vault.KDF,
		"expires_at":   invite.ExpiresAt,
	})
}

// vaultInUse — ключ хранилища уже создан: он лежит в конверте, в истории или
// на подключённом устройстве. Ссылка без ключа такому хранилищу не подойдёт:
// клиент создаст второй ключ и не прочитает старые данные.
func vaultInUse(vault *model.Vault, devices []model.Device) bool {
	return vault.KeyEnvelope != "" || vault.HeadCommit != "" || len(devices) > 0
}

// vaultRequiresKey — то же для публичного ответа: устройства нужно перечитать.
func (s *Server) vaultRequiresKey(ctx context.Context, vault *model.Vault) bool {
	devices, err := s.repo.ListDevices(ctx, vault.ID)
	return err != nil || vaultInUse(vault, devices)
}

// apiVaultKey отдаёт конверт ключа по действующему приглашению.
// Конверт бесполезен без пароля, поэтому его можно выдать до спаривания:
// плагин проверяет пароль локально и не создаёт устройство зря.
func (s *Server) apiVaultKey(w http.ResponseWriter, r *http.Request) {
	token := r.URL.Query().Get("t")
	if token == "" {
		s.fail(w, http.StatusBadRequest, "нет токена приглашения")
		return
	}
	invite, err := s.repo.InviteByTokenHash(r.Context(), hashToken(token))
	if err != nil || invite.VaultID != r.PathValue("id") {
		s.fail(w, http.StatusNotFound, "приглашение недействительно или истекло")
		return
	}
	vault, err := s.repo.VaultByID(r.Context(), invite.VaultID)
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	if vault.KeyEnvelope == "" {
		s.fail(w, http.StatusNotFound, "ключ ещё не создан")
		return
	}
	s.json(w, http.StatusOK, map[string]any{
		"kdf":          vault.KDF,
		"key_envelope": vault.KeyEnvelope,
	})
}

type pairRequest struct {	Invite           string `json:"invite"`
	DeviceName       string `json:"device_name"`
	KDF              string `json:"kdf"`
	KeyEnvelope      string `json:"key_envelope"`
	RecoveryEnvelope string `json:"recovery_envelope"`
}

// apiPair обменивает одноразовое приглашение на токен устройства.
func (s *Server) apiPair(w http.ResponseWriter, r *http.Request) {
	var req pairRequest
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	if req.Invite == "" {
		s.fail(w, http.StatusBadRequest, "пустое приглашение")
		return
	}
	invite, err := s.repo.InviteByTokenHash(r.Context(), hashToken(req.Invite))
	if err != nil {
		s.fail(w, http.StatusUnauthorized, "приглашение недействительно или истекло")
		return
	}
	vault, err := s.repo.VaultByID(r.Context(), invite.VaultID)
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}

	// Первый ключ хранилища задаётся только если он передан явно. При
	// подключении по ссылке с ключом конверт не нужен: мастер-ключ живёт на
	// устройствах, а сервер хранит лишь шифртекст.
	if vault.KeyEnvelope == "" && req.KeyEnvelope != "" {
		// Подменить ключ у непустого хранилища нельзя: старые блобы останутся
		// зашифрованными прежним, и все устройства получат «invalid tag».
		if s.vaultRequiresKey(r.Context(), vault) {
			s.fail(w, http.StatusConflict, "ключ уже создан на устройстве, задать его заново нельзя")
			return
		}
		if req.KDF == "" {
			s.fail(w, http.StatusBadRequest, "нужны параметры KDF")
			return
		}
		if err := s.repo.SetVaultKeys(r.Context(), vault.ID, req.KDF, req.KeyEnvelope, req.RecoveryEnvelope); err != nil {
			s.fail(w, http.StatusInternalServerError, "не удалось сохранить ключи")
			return
		}
		vault.KDF = req.KDF
		vault.KeyEnvelope = req.KeyEnvelope
	}

	name := strings.TrimSpace(req.DeviceName)
	if name == "" {
		name = "Obsidian"
	}
	token := auth.RandomToken(32)
	device := &model.Device{
		ID:        auth.NewID(),
		UserID:    vault.OwnerID,
		VaultID:   vault.ID,
		Name:      truncate(name, 90),
		TokenHash: hashToken(token),
	}
	if err := s.repo.CreateDevice(r.Context(), device); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось создать устройство")
		return
	}
	if err := s.repo.UseInvite(r.Context(), invite.ID, time.Now().UTC()); err != nil {
		s.fail(w, http.StatusConflict, "приглашение уже использовано")
		return
	}
	s.repo.Audit(r.Context(), vault.OwnerID, "device_pair", device.Name)
	s.json(w, http.StatusCreated, map[string]any{
		"device_id":    device.ID,
		"device_token": token,
		"vault_id":     vault.ID,
		"vault_name":   vault.Name,
		"kdf":          vault.KDF,
		"key_envelope": vault.KeyEnvelope,
	})
}

// apiHead отдаёт голову хранилища; с ?wait= держит запрос до изменения.
func (s *Server) apiHead(w http.ResponseWriter, r *http.Request) {
	vaultID := r.PathValue("id")
	wait := 0
	if raw := r.URL.Query().Get("wait"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			wait = min(n, 30)
		}
	}
	since := r.URL.Query().Get("since")
	deadline := time.Now().Add(time.Duration(wait) * time.Second)

	for {
		vault, err := s.repo.VaultByID(r.Context(), vaultID)
		if err != nil {
			s.fail(w, http.StatusNotFound, "хранилище не найдено")
			return
		}
		if vault.HeadCommit != since || wait == 0 || time.Now().After(deadline) {
			s.writeHead(w, r, vault)
			return
		}
		changed, unsubscribe := s.hub.Subscribe(vaultID)
		timer := time.NewTimer(time.Second)
		select {
		case <-changed:
			timer.Stop()
			unsubscribe()
			continue
		case <-timer.C:
			unsubscribe()
		case <-r.Context().Done():
			timer.Stop()
			unsubscribe()
			return
		}
	}
}

func (s *Server) writeHead(w http.ResponseWriter, r *http.Request, vault *model.Vault) {
	response := map[string]any{
		"commit":   vault.HeadCommit,
		"manifest": "",
		"parents":  []string{},
	}
	if vault.HeadCommit != "" {
		if commit, err := s.repo.CommitByID(r.Context(), vault.HeadCommit); err == nil {
			response["manifest"] = commit.Manifest
			response["parents"] = commit.Parents
			response["created_at"] = commit.CreatedAt
		}
	}
	s.json(w, http.StatusOK, response)
}

// apiCommit отдаёт коммит.
func (s *Server) apiCommit(w http.ResponseWriter, r *http.Request) {
	commit, err := s.repo.CommitByID(r.Context(), r.PathValue("cid"))
	if err != nil || commit.VaultID != r.PathValue("id") {
		s.fail(w, http.StatusNotFound, "коммит не найден")
		return
	}
	devices, _ := s.repo.ListDevices(r.Context(), commit.VaultID)
	names := make(map[string]string, len(devices))
	for _, d := range devices {
		names[d.ID] = d.Name
	}
	s.json(w, http.StatusOK, map[string]any{"commit": commitToDTO(commit, names)})
}

// apiHave отвечает, каких блобов не хватает в хранилище.
func (s *Server) apiHave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Hashes []string `json:"hashes"`
	}
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	if len(req.Hashes) > 5000 {
		s.fail(w, http.StatusBadRequest, "слишком много хэшей за раз")
		return
	}
	valid := make([]string, 0, len(req.Hashes))
	for _, h := range req.Hashes {
		if blob.ValidHash(h) {
			valid = append(valid, h)
		}
	}
	missing, err := s.repo.MissingBlobs(r.Context(), r.PathValue("id"), valid)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось проверить блобы")
		return
	}
	s.json(w, http.StatusOK, map[string]any{"missing": missing})
}

// apiBlobGet отдаёт шифртекст.
func (s *Server) apiBlobGet(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !blob.ValidHash(hash) {
		s.fail(w, http.StatusBadRequest, "некорректный хэш")
		return
	}
	exists, err := s.repo.BlobExists(r.Context(), r.PathValue("id"), hash)
	if err != nil || !exists {
		s.fail(w, http.StatusNotFound, "блоб не найден")
		return
	}
	file, err := s.blobs.Open(hash)
	if err != nil {
		s.fail(w, http.StatusNotFound, "блоб не найден на диске")
		return
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось прочитать блоб")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("ETag", `"`+hash+`"`)
	http.ServeContent(w, r, hash, info.ModTime(), file)
}

// apiBlobPut принимает шифртекст. Хэш в пути должен совпадать с содержимым.
func (s *Server) apiBlobPut(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	vaultID := r.PathValue("id")
	if !blob.ValidHash(hash) {
		s.fail(w, http.StatusBadRequest, "некорректный хэш")
		return
	}
	vault, err := s.repo.VaultByID(r.Context(), vaultID)
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	if r.ContentLength > s.cfg.Limits.MaxBlobBytes {
		s.fail(w, http.StatusRequestEntityTooLarge, "файл больше лимита")
		return
	}
	owner, _ := s.repo.UserByID(r.Context(), vault.OwnerID)
	quota := s.userQuota(owner)
	ownerUsed, err := s.repo.UserBlobBytes(r.Context(), vault.OwnerID)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось посчитать занятое место")
		return
	}
	if quota > 0 && ownerUsed >= quota {
		s.fail(w, http.StatusRequestEntityTooLarge, "квота хранилища исчерпана")
		return
	}

	size, err := s.blobs.Put(hash, r.Body, s.cfg.Limits.MaxBlobBytes)
	switch {
	case errors.Is(err, blob.ErrTooLarge):
		s.fail(w, http.StatusRequestEntityTooLarge, "файл больше лимита")
		return
	case errors.Is(err, blob.ErrHashMismatch):
		s.fail(w, http.StatusBadRequest, "хэш не совпал с содержимым")
		return
	case err != nil:
		s.fail(w, http.StatusInternalServerError, "не удалось сохранить блоб")
		return
	}

	if quota > 0 && ownerUsed+size > quota {
		_ = s.blobs.Delete(hash)
		s.fail(w, http.StatusRequestEntityTooLarge, "квота хранилища исчерпана")
		return
	}
	if err := s.repo.SaveBlob(r.Context(), &model.Blob{VaultID: vaultID, Hash: hash, Size: size}); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось зарегистрировать блоб")
		return
	}
	s.json(w, http.StatusCreated, map[string]any{"hash": hash, "size": size})
}

type commitRequest struct {
	ID         string          `json:"id"`
	Parents    []string        `json:"parents"`
	Manifest   string          `json:"manifest"`
	Stats      json.RawMessage `json:"stats"`
	BytesAdded int64           `json:"bytes_added"`
}

// apiCommitCreate создаёт коммит с проверкой, что голова не уехала.
func (s *Server) apiCommitCreate(w http.ResponseWriter, r *http.Request) {
	var req commitRequest
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	vaultID := r.PathValue("id")
	if req.ID == "" || len(req.ID) > 36 {
		s.fail(w, http.StatusBadRequest, "некорректный id коммита")
		return
	}
	if !blob.ValidHash(req.Manifest) {
		s.fail(w, http.StatusBadRequest, "некорректный манифест")
		return
	}
	exists, err := s.repo.BlobExists(r.Context(), vaultID, req.Manifest)
	if err != nil || !exists {
		s.fail(w, http.StatusBadRequest, "манифест не загружен")
		return
	}

	// Идемпотентность: повторный запрос с тем же id не создаёт дубль.
	if done, err := s.repo.CommitExists(r.Context(), req.ID); err == nil && done {
		commit, err := s.repo.CommitByID(r.Context(), req.ID)
		if err != nil {
			s.fail(w, http.StatusInternalServerError, "не удалось прочитать коммит")
			return
		}
		s.json(w, http.StatusOK, map[string]any{"commit": commitToDTO(commit, nil)})
		return
	}

	vault, err := s.repo.VaultByID(r.Context(), vaultID)
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return
	}
	if vault.HeadCommit != "" && !contains(req.Parents, vault.HeadCommit) {
		s.failHead(w, r, vault)
		return
	}
	if vault.HeadCommit == "" && len(req.Parents) > 0 {
		s.fail(w, http.StatusConflict, "история ещё не начата")
		return
	}

	stats := string(req.Stats)
	if stats == "" {
		stats = "{}"
	}
	commit := &model.Commit{
		ID:           req.ID,
		VaultID:      vaultID,
		AuthorDevice: deviceFrom(r.Context()).ID,
		Parents:      req.Parents,
		Manifest:     req.Manifest,
		Stats:        stats,
		BytesAdded:   req.BytesAdded,
	}
	if err := s.repo.CreateCommit(r.Context(), commit, vault.HeadCommit); err != nil {
		if errors.Is(err, storage.ErrHeadConflict) {
			// Кто-то успел раньше — отдаём актуальную голову, клиент смерит заново.
			fresh, lookupErr := s.repo.VaultByID(r.Context(), vaultID)
			if lookupErr != nil {
				// Хранилище успели удалить: конфликта головы больше нет, но и
				// актуальную голову показать нечем.
				s.fail(w, http.StatusNotFound, "хранилище не найдено")
				return
			}
			s.failHead(w, r, fresh)
			return
		}
		s.fail(w, http.StatusInternalServerError, "не удалось создать коммит")
		return
	}
	s.hub.Notify(vaultID)
	s.repo.Audit(r.Context(), "", "commit", commit.ID)
	s.json(w, http.StatusCreated, map[string]any{"commit": commitToDTO(commit, nil)})
}

func (s *Server) failHead(w http.ResponseWriter, r *http.Request, vault *model.Vault) {
	// failHead зовут и после неудачного перечитывания хранилища, поэтому
	// «голова изменилась» должна переживать nil: падать в ответ на конфликт
	// хуже, чем отдать пустую голову.
	response := map[string]any{"error": "голова изменилась", "head": "", "parents": []string{}}
	if vault != nil {
		response["head"] = vault.HeadCommit
		if vault.HeadCommit != "" {
			if commit, err := s.repo.CommitByID(r.Context(), vault.HeadCommit); err == nil {
				response["manifest"] = commit.Manifest
				response["parents"] = commit.Parents
			}
		}
	}
	s.json(w, http.StatusConflict, response)
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}
