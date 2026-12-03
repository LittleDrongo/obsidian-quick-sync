package api

import (
	"net"
	"net/http"
	"strings"
	"time"

	"quicksync/internal/auth"
	"quicksync/internal/model"
)

type credentials struct {
	Login    string `json:"login"`
	Password string `json:"password"`
}

func (s *Server) apiLogin(w http.ResponseWriter, r *http.Request) {
	var req credentials
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	user, err := s.repo.UserByLogin(r.Context(), normalizeLogin(req.Login))
	if err != nil || !auth.VerifyPassword(user.PassHash, req.Password) {
		s.fail(w, http.StatusUnauthorized, "неверный логин или пароль")
		return
	}
	if err := s.startSession(w, r, user); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось создать сессию")
		return
	}
	s.repo.Audit(r.Context(), user.ID, "login", "")
	s.json(w, http.StatusOK, map[string]any{"user": publicUser(user)})
}

func (s *Server) apiLogout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		_ = s.repo.DeleteSession(r.Context(), hashToken(cookie.Value))
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/", MaxAge: -1, HttpOnly: true,
	})
	s.json(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) apiMe(w http.ResponseWriter, r *http.Request) {
	s.json(w, http.StatusOK, map[string]any{"user": publicUser(userFrom(r.Context()))})
}

func (s *Server) apiUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.repo.ListUsers(r.Context())
	if err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось прочитать аккаунты")
		return
	}
	out := make([]map[string]any, 0, len(users))
	for i := range users {
		out = append(out, publicUser(&users[i]))
	}
	s.json(w, http.StatusOK, map[string]any{"users": out})
}

func (s *Server) apiUserCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Login    string `json:"login"`
		Password string `json:"password"`
		IsAdmin  bool   `json:"is_admin"`
	}
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	user, err := s.createUser(r, req.Login, req.Password, req.IsAdmin)
	if err != nil {
		s.fail(w, http.StatusBadRequest, err.Error())
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "user_create", user.Login)
	s.json(w, http.StatusCreated, map[string]any{"user": publicUser(user)})
}

// apiUserUpdate задаёт личный лимит пользователя.
func (s *Server) apiUserUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		QuotaBytes int64 `json:"quota_bytes"`
	}
	if err := decodeJSON(r, &req); err != nil {
		s.fail(w, http.StatusBadRequest, "некорректный запрос")
		return
	}
	if req.QuotaBytes < 0 {
		s.fail(w, http.StatusBadRequest, "лимит не может быть отрицательным")
		return
	}
	user, err := s.repo.UserByID(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, http.StatusNotFound, "аккаунт не найден")
		return
	}
	if err := s.repo.SetUserQuota(r.Context(), user.ID, req.QuotaBytes); err != nil {
		s.fail(w, http.StatusInternalServerError, "не удалось сохранить лимит")
		return
	}
	user.QuotaBytes = req.QuotaBytes
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "user_quota", user.Login)
	s.json(w, http.StatusOK, map[string]any{"user": publicUser(user)})
}

// createUser — общая логика для API и панели. Логин произвольный, не обязательно email.
func (s *Server) createUser(r *http.Request, login, password string, isAdmin bool) (*model.User, error) {
	login = normalizeLogin(login)
	if err := validateLogin(login); err != nil {
		return nil, err
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return nil, err
	}
	user := &model.User{
		ID:       auth.NewID(),
		Login:    login,
		PassHash: hash,
		IsAdmin:  isAdmin,
	}
	if err := s.repo.CreateUser(r.Context(), user); err != nil {
		return nil, errString("аккаунт с таким логином уже есть")
	}
	return user, nil
}

// normalizeLogin приводит логин к нижнему регистру и убирает пробелы по краям.
func normalizeLogin(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

// validateLogin проверяет, что логин пригоден для входа.
func validateLogin(login string) error {
	if len(login) < 2 {
		return errString("логин короче 2 символов")
	}
	if len(login) > 100 {
		return errString("логин длиннее 100 символов")
	}
	if strings.ContainsAny(login, " \t\r\n") {
		return errString("логин не должен содержать пробелы")
	}
	return nil
}

func (s *Server) startSession(w http.ResponseWriter, r *http.Request, user *model.User) error {
	token := auth.RandomToken(32)
	expires := time.Now().UTC().Add(s.cfg.SessionTTL())
	session := &model.Session{
		ID:        hashToken(token),
		UserID:    user.ID,
		ExpiresAt: expires,
		IP:        clientIP(r),
		UserAgent: truncate(r.UserAgent(), 250),
	}
	if err := s.repo.CreateSession(r.Context(), session); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		Expires:  expires,
		HttpOnly: true,
		Secure:   strings.HasPrefix(s.cfg.Server.PublicURL, "https://"),
		SameSite: http.SameSiteLaxMode,
	})
	return nil
}

// userQuota возвращает действующий лимит: личный, иначе общий из конфига.
func (s *Server) userQuota(user *model.User) int64 {
	if user != nil && user.QuotaBytes > 0 {
		return user.QuotaBytes
	}
	return s.cfg.Limits.UserQuotaBytes
}

func publicUser(u *model.User) map[string]any {
	if u == nil {
		return nil
	}
	return map[string]any{
		"id":          u.ID,
		"login":       u.Login,
		"is_admin":    u.IsAdmin,
		"quota_bytes": u.QuotaBytes,
	}
}

func clientIP(r *http.Request) string {
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		first, _, _ := strings.Cut(forwarded, ",")
		return strings.TrimSpace(first)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

type errString string

func (e errString) Error() string { return string(e) }
