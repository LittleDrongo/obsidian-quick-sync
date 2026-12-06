// Package api: HTTP-роутер, middleware и обработчики.
package api

import (
	"context"
	"encoding/json"
	"html/template"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"quicksync/internal/auth"
	"quicksync/internal/blob"
	"quicksync/internal/config"
	"quicksync/internal/model"
	"quicksync/internal/storage"
)

// Server держит зависимости обработчиков.
type Server struct {
	cfg     *config.Config
	repo    *storage.Repo
	blobs   *blob.Store
	hub     *Hub
	version string
	tmpl    map[string]*template.Template
	started time.Time
}

// New создаёт сервер API.
func New(cfg *config.Config, repo *storage.Repo, blobs *blob.Store, version string) (*Server, error) {
	tmpl, err := loadTemplates()
	if err != nil {
		return nil, err
	}
	return &Server{
		cfg:     cfg,
		repo:    repo,
		blobs:   blobs,
		hub:     NewHub(),
		version: version,
		tmpl:    tmpl,
		started: time.Now(),
	}, nil
}

// Handler собирает маршруты.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", s.health)
	mux.Handle("GET /static/", http.StripPrefix("/static/", staticHandler()))

	// Панель.
	mux.HandleFunc("GET /login", s.pageLogin)
	mux.HandleFunc("POST /login", s.pageLoginPost)
	mux.HandleFunc("GET /setup", s.pageSetup)
	mux.HandleFunc("POST /setup", s.pageSetupPost)
	mux.HandleFunc("POST /logout", s.pageLogout)
	mux.HandleFunc("GET /{$}", s.asPageUser(s.pageDashboard))
	mux.HandleFunc("POST /vaults", s.asPageUser(s.pageVaultCreate))
	mux.HandleFunc("GET /vaults/{id}", s.asPageUser(s.pageVault))
	mux.HandleFunc("POST /vaults/{id}/rename", s.asPageUser(s.pageVaultRename))
	mux.HandleFunc("POST /vaults/{id}/delete", s.asPageUser(s.pageVaultDelete))
	mux.HandleFunc("POST /vaults/{id}/invites", s.asPageUser(s.pageInviteCreate))
	mux.HandleFunc("POST /vaults/{id}/devices/{did}/revoke", s.asPageUser(s.pageDeviceRevoke))
	mux.HandleFunc("GET /admin", s.asPageAdmin(s.pageAdmin))
	mux.HandleFunc("POST /admin/users", s.asPageAdmin(s.pageUserCreate))
	mux.HandleFunc("POST /admin/users/{id}/quota", s.asPageAdmin(s.pageUserQuota))

	// API: аккаунты и панель.
	mux.HandleFunc("POST /api/v1/auth/login", s.apiLogin)
	mux.HandleFunc("POST /api/v1/auth/logout", s.apiLogout)
	mux.HandleFunc("GET /api/v1/me", s.asUser(s.apiMe))
	mux.HandleFunc("GET /api/v1/users", s.asAdmin(s.apiUsers))
	mux.HandleFunc("POST /api/v1/users", s.asAdmin(s.apiUserCreate))
	mux.HandleFunc("PUT /api/v1/users/{id}", s.asAdmin(s.apiUserUpdate))

	// API: хранилища.
	mux.HandleFunc("GET /api/v1/vaults", s.asUser(s.apiVaults))
	mux.HandleFunc("POST /api/v1/vaults", s.asUser(s.apiVaultCreate))
	mux.HandleFunc("GET /api/v1/vaults/{id}", s.asUser(s.apiVault))
	mux.HandleFunc("PUT /api/v1/vaults/{id}", s.asUser(s.apiVaultUpdate))
	mux.HandleFunc("DELETE /api/v1/vaults/{id}", s.asUser(s.apiVaultDelete))
	mux.HandleFunc("GET /api/v1/vaults/{id}/usage", s.asVaultReader(s.apiVaultUsage))
	mux.HandleFunc("POST /api/v1/vaults/{id}/invites", s.asVaultReader(s.apiInviteCreate))
	mux.HandleFunc("GET /api/v1/vaults/{id}/journal", s.asVaultReader(s.apiJournal))
	mux.HandleFunc("GET /api/v1/vaults/{id}/devices", s.asUser(s.apiDevices))
	mux.HandleFunc("DELETE /api/v1/vaults/{id}/devices/self", s.asDevice(s.apiDeviceSelfRevoke))
	mux.HandleFunc("DELETE /api/v1/vaults/{id}/devices/{did}", s.asUser(s.apiDeviceRevoke))

	// API: спаривание устройств.
	mux.HandleFunc("GET /api/v1/public/vaults/{id}", s.apiVaultPublic)
	mux.HandleFunc("GET /api/v1/public/vaults/{id}/key", s.apiVaultKey)
	mux.HandleFunc("POST /api/v1/pair", s.apiPair)

	// API: синхронизация (device token).
	mux.HandleFunc("GET /api/v1/vaults/{id}/head", s.asDevice(s.apiHead))
	mux.HandleFunc("GET /api/v1/vaults/{id}/commits/{cid}", s.asDevice(s.apiCommit))
	mux.HandleFunc("POST /api/v1/vaults/{id}/have", s.asDevice(s.apiHave))
	mux.HandleFunc("GET /api/v1/vaults/{id}/blobs/{hash}", s.asDevice(s.apiBlobGet))
	mux.HandleFunc("PUT /api/v1/vaults/{id}/blobs/{hash}", s.asDevice(s.apiBlobPut))
	mux.HandleFunc("POST /api/v1/vaults/{id}/commits", s.asDevice(s.apiCommitCreate))

	return logRequests(mux)
}

// ---------- контекст ----------

type ctxKey int

const (
	ctxUser ctxKey = iota
	ctxDevice
)

func userFrom(ctx context.Context) *model.User {
	u, _ := ctx.Value(ctxUser).(*model.User)
	return u
}

func deviceFrom(ctx context.Context) *model.Device {
	d, _ := ctx.Value(ctxDevice).(*model.Device)
	return d
}

// ---------- ответы ----------

func (s *Server) json(w http.ResponseWriter, code int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	if payload != nil {
		_ = json.NewEncoder(w).Encode(payload)
	}
}

func (s *Server) fail(w http.ResponseWriter, code int, message string) {
	s.json(w, code, map[string]string{"error": message})
}

func decodeJSON(r *http.Request, dst any) error {
	defer func() { _ = r.Body.Close() }()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

// ---------- health ----------

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	s.json(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"version": s.version,
		"uptime":  time.Since(s.started).Round(time.Second).String(),
	})
}

// ---------- auth middleware ----------

const sessionCookie = "qs_session"

func (s *Server) sessionUser(r *http.Request) *model.User {
	cookie, err := r.Cookie(sessionCookie)
	if err != nil || cookie.Value == "" {
		return nil
	}
	user, err := s.repo.SessionUser(r.Context(), hashToken(cookie.Value))
	if err != nil {
		return nil
	}
	return user
}

func (s *Server) asUser(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := s.sessionUser(r)
		if user == nil {
			s.fail(w, http.StatusUnauthorized, "требуется авторизация")
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), ctxUser, user)))
	}
}

func (s *Server) asAdmin(next http.HandlerFunc) http.HandlerFunc {
	return s.asUser(func(w http.ResponseWriter, r *http.Request) {
		if !userFrom(r.Context()).IsAdmin {
			s.fail(w, http.StatusForbidden, "нужны права администратора")
			return
		}
		next(w, r)
	})
}

func (s *Server) device(r *http.Request) *model.Device {
	header := r.Header.Get("Authorization")
	token, ok := strings.CutPrefix(header, "Bearer ")
	if !ok || token == "" {
		return nil
	}
	device, err := s.repo.DeviceByTokenHash(r.Context(), hashToken(token))
	if err != nil {
		return nil
	}
	return device
}

func (s *Server) asDevice(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		device := s.device(r)
		if device == nil {
			s.fail(w, http.StatusUnauthorized, "неверный токен устройства")
			return
		}
		if device.VaultID != r.PathValue("id") {
			s.fail(w, http.StatusForbidden, "токен не от этого хранилища")
			return
		}
		_ = s.repo.TouchDevice(r.Context(), device.ID)
		next(w, r.WithContext(context.WithValue(r.Context(), ctxDevice, device)))
	}
}

// asVaultReader пускает и устройство, и пользователя-участника.
func (s *Server) asVaultReader(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if device := s.device(r); device != nil {
			if device.VaultID != r.PathValue("id") {
				s.fail(w, http.StatusForbidden, "токен не от этого хранилища")
				return
			}
			next(w, r.WithContext(context.WithValue(r.Context(), ctxDevice, device)))
			return
		}
		user := s.sessionUser(r)
		if user == nil {
			s.fail(w, http.StatusUnauthorized, "требуется авторизация")
			return
		}
		ok, err := s.repo.CanAccess(r.Context(), r.PathValue("id"), user.ID)
		if err != nil || !ok {
			s.fail(w, http.StatusForbidden, "нет доступа к хранилищу")
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), ctxUser, user)))
	}
}

// vaultForUser достаёт хранилище и проверяет доступ. При ошибке отвечает сам.
func (s *Server) vaultForUser(w http.ResponseWriter, r *http.Request) (*model.Vault, bool) {
	user := userFrom(r.Context())
	vault, err := s.repo.VaultByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, http.StatusNotFound, "хранилище не найдено")
		return nil, false
	}
	ok, err := s.repo.CanAccess(r.Context(), vault.ID, user.ID)
	if err != nil || !ok {
		s.fail(w, http.StatusForbidden, "нет доступа к хранилищу")
		return nil, false
	}
	return vault, true
}

// ---------- логирование ----------

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		if strings.HasPrefix(r.URL.Path, "/static/") {
			return
		}
		slog.Info("http",
			"method", r.Method,
			"path", r.URL.Path,
			"status", sw.status,
			"ms", time.Since(start).Milliseconds(),
		)
	})
}

// ---------- long-poll ----------

// Hub будит ожидающих при появлении нового коммита в хранилище.
type Hub struct {
	mu      sync.Mutex
	waiters map[string][]chan struct{}
}

// NewHub создаёт hub.
func NewHub() *Hub {
	return &Hub{waiters: make(map[string][]chan struct{})}
}

// Subscribe возвращает канал, закрываемый при изменении головы.
func (h *Hub) Subscribe(vaultID string) (<-chan struct{}, func()) {
	ch := make(chan struct{})
	h.mu.Lock()
	h.waiters[vaultID] = append(h.waiters[vaultID], ch)
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		list := h.waiters[vaultID]
		for i, item := range list {
			if item == ch {
				h.waiters[vaultID] = append(list[:i], list[i+1:]...)
				break
			}
		}
		if len(h.waiters[vaultID]) == 0 {
			delete(h.waiters, vaultID)
		}
	}
}

// Notify закрывает каналы всех ожидающих хранилища.
func (h *Hub) Notify(vaultID string) {
	h.mu.Lock()
	list := h.waiters[vaultID]
	delete(h.waiters, vaultID)
	h.mu.Unlock()
	for _, ch := range list {
		close(ch)
	}
}

// ---------- утилиты ----------

// hashToken — то, что хранится в базе вместо токена.
func hashToken(token string) string { return auth.SHA256Hex(token) }
