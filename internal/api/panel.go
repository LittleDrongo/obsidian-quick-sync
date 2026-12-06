package api

import (
	"math"
	"context"
	"encoding/json"
	"fmt"
	"html/template"
	"io/fs"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"quicksync/internal/auth"
	"quicksync/internal/model"
	"quicksync/web"
)

// pageData — данные для шаблонов панели.
type pageData struct {
	Title     string
	Version   string
	User      *model.User
	Error     string
	Vaults    []vaultCard
	Vault     *model.Vault
	UsedBytes string
	TotalUsed string
	Devices   []model.Device
	Commits   []commitView
	Users     []model.User
	AdminUsers []adminUserRow
	AdminTotal string
	InviteURL string
	InviteExp string
	// InviteBlocked — по хранилищу уже подключались: ключ живёт на устройстве,
	// поэтому ссылку из панели выдавать нельзя, она без ключа.
	InviteBlocked bool
	Quota         string
}

type adminUserRow struct {
	ID         string
	Login      string
	IsAdmin    bool
	Created    string
	CreatedISO string
	Used       string
	UsedBytes  int64
	Quota      string
	QuotaBytes int64
	QuotaGB    float64
	QuotaText  string
	Percent    int
}

type vaultCard struct {	ID        string
	Name      string
	HeadShort string
	Used      string
	Created   string
}

type commitView struct {
	ID        string
	Device    string
	Created   string
	CreatedISO string
	Files     int
	Added     int
	Modified  int
	Deleted   int
	Conflicts int
	Bytes     string
	Parents   int
}

var templateFuncs = template.FuncMap{
	"humanBytes": humanBytes,
	"dt": func(t time.Time) string {
		if t.IsZero() {
			return "—"
		}
		return t.Local().Format("02.01.2006 15:04")
	},
}

func loadTemplates() (map[string]*template.Template, error) {
	pages := []string{"login.html", "setup.html", "dashboard.html", "vault.html", "admin.html"}
	out := make(map[string]*template.Template, len(pages))
	for _, page := range pages {
		t, err := template.New("base").Funcs(templateFuncs).ParseFS(
			web.FS, "templates/base.html", "templates/"+page,
		)
		if err != nil {
			return nil, fmt.Errorf("шаблон %s: %w", page, err)
		}
		out[page] = t
	}
	return out, nil
}

func staticHandler() http.Handler {
	sub, err := fs.Sub(web.FS, "static")
	if err != nil {
		return http.NotFoundHandler()
	}
	return http.FileServer(http.FS(sub))
}

func (s *Server) render(w http.ResponseWriter, r *http.Request, page string, data pageData) {
	t, ok := s.tmpl[page]
	if !ok {
		http.Error(w, "шаблон не найден", http.StatusInternalServerError)
		return
	}
	if data.User == nil {
		data.User = userFrom(r.Context())
	}
	data.Version = s.version
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := t.ExecuteTemplate(w, "base.html", data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// ---------- middleware для страниц ----------

func (s *Server) asPageUser(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := s.sessionUser(r)
		if user == nil {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		next(w, r.WithContext(context.WithValue(r.Context(), ctxUser, user)))
	}
}

func (s *Server) asPageAdmin(next http.HandlerFunc) http.HandlerFunc {
	return s.asPageUser(func(w http.ResponseWriter, r *http.Request) {
		if !userFrom(r.Context()).IsAdmin {
			http.Error(w, "нужны права администратора", http.StatusForbidden)
			return
		}
		next(w, r)
	})
}

func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(parsed.Host, r.Host)
}

// ---------- вход ----------

func (s *Server) pageLogin(w http.ResponseWriter, r *http.Request) {
	if n, _ := s.repo.CountUsers(r.Context()); n == 0 {
		http.Redirect(w, r, "/setup", http.StatusSeeOther)
		return
	}
	s.render(w, r, "login.html", pageData{Title: "Вход"})
}

func (s *Server) pageLoginPost(w http.ResponseWriter, r *http.Request) {
	login := normalizeLogin(r.FormValue("login"))
	password := r.FormValue("password")
	user, err := s.repo.UserByLogin(r.Context(), login)
	if err != nil || !auth.VerifyPassword(user.PassHash, password) {
		s.render(w, r, "login.html", pageData{Title: "Вход", Error: "Неверный логин или пароль"})
		return
	}
	if err := s.startSession(w, r, user); err != nil {
		s.render(w, r, "login.html", pageData{Title: "Вход", Error: "Не удалось создать сессию"})
		return
	}
	s.repo.Audit(r.Context(), user.ID, "login", "panel")
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (s *Server) pageSetup(w http.ResponseWriter, r *http.Request) {
	if n, _ := s.repo.CountUsers(r.Context()); n > 0 {
		http.Redirect(w, r, "/login", http.StatusSeeOther)
		return
	}
	s.render(w, r, "setup.html", pageData{Title: "Первый запуск"})
}

func (s *Server) pageSetupPost(w http.ResponseWriter, r *http.Request) {
	if n, _ := s.repo.CountUsers(r.Context()); n > 0 {
		http.Error(w, "администратор уже создан", http.StatusForbidden)
		return
	}
	email := r.FormValue("login")
	password := r.FormValue("password")
	user, err := s.createUser(r, email, password, true)
	if err != nil {
		s.render(w, r, "setup.html", pageData{Title: "Первый запуск", Error: err.Error()})
		return
	}
	if err := s.startSession(w, r, user); err != nil {
		http.Redirect(w, r, "/login", http.StatusSeeOther)
		return
	}
	s.repo.Audit(r.Context(), user.ID, "setup", "")
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (s *Server) pageLogout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(sessionCookie); err == nil && cookie.Value != "" {
		_ = s.repo.DeleteSession(r.Context(), hashToken(cookie.Value))
	}
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", MaxAge: -1, HttpOnly: true})
	http.Redirect(w, r, "/login", http.StatusSeeOther)
}

// ---------- хранилища ----------

func (s *Server) pageDashboard(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r.Context())
	vaults, err := s.repo.VaultsForUser(r.Context(), user.ID)
	if err != nil {
		http.Error(w, "не удалось прочитать хранилища", http.StatusInternalServerError)
		return
	}
	cards := make([]vaultCard, 0, len(vaults))
	for i := range vaults {
		v := &vaults[i]
		used, _ := s.repo.BlobBytes(r.Context(), v.ID)
		head := "—"
		if v.HeadCommit != "" {
			head = shortID(v.HeadCommit)
		}
		cards = append(cards, vaultCard{
			ID: v.ID, Name: v.Name, HeadShort: head,
			Used: humanBytes(used), Created: v.CreatedAt.Local().Format("02.01.2006"),
		})
	}
	total, _ := s.repo.UserBlobBytes(r.Context(), user.ID)
	s.render(w, r, "dashboard.html", pageData{
		Title:     "Хранилища",
		Vaults:    cards,
		TotalUsed: humanBytes(total),
		Quota:     humanBytes(s.cfg.Limits.UserQuotaBytes),
	})
}

func (s *Server) pageVaultCreate(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	name := strings.TrimSpace(r.FormValue("name"))
	if name == "" {
		name = "Моё хранилище"
	}
	vault := &model.Vault{
		ID:      auth.NewID(),
		OwnerID: userFrom(r.Context()).ID,
		Name:    truncate(name, 200),
	}
	if err := s.repo.CreateVault(r.Context(), vault); err != nil {
		http.Error(w, "не удалось создать хранилище", http.StatusInternalServerError)
		return
	}
	s.repo.Audit(r.Context(), vault.OwnerID, "vault_create", vault.ID)
	http.Redirect(w, r, "/vaults/"+vault.ID, http.StatusSeeOther)
}

func (s *Server) pageVault(w http.ResponseWriter, r *http.Request) {
	s.renderVault(w, r, "", time.Time{}, "")
}

// pageVaultRename переименовывает хранилище из панели.
func (s *Server) pageVaultRename(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	if vault.OwnerID != userFrom(r.Context()).ID {
		http.Error(w, "переименовать может только владелец", http.StatusForbidden)
		return
	}
	name := strings.TrimSpace(r.FormValue("name"))
	if name == "" || len([]rune(name)) > 200 {
		http.Error(w, "имя должно быть от 1 до 200 символов", http.StatusBadRequest)
		return
	}
	if err := s.repo.RenameVault(r.Context(), vault.ID, name); err != nil {
		http.Error(w, "не удалось переименовать", http.StatusInternalServerError)
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "vault_rename", vault.ID)
	http.Redirect(w, r, "/vaults/"+vault.ID, http.StatusSeeOther)
}

// pageVaultDelete удаляет хранилище со всеми данными.
func (s *Server) pageVaultDelete(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	if vault.OwnerID != userFrom(r.Context()).ID {
		http.Error(w, "удалить может только владелец", http.StatusForbidden)
		return
	}
	hashes, err := s.repo.DeleteVault(r.Context(), vault.ID)
	if err != nil {
		http.Error(w, "не удалось удалить хранилище", http.StatusInternalServerError)
		return
	}
	for _, hash := range hashes {
		_ = s.blobs.Delete(hash)
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "vault_delete", vault.ID)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (s *Server) renderVault(w http.ResponseWriter, r *http.Request, inviteURL string, inviteExp time.Time, message string) {
	vault, err := s.repo.VaultByID(r.Context(), r.PathValue("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ok, err := s.repo.CanAccess(r.Context(), vault.ID, userFrom(r.Context()).ID)
	if err != nil || !ok {
		http.Error(w, "нет доступа", http.StatusForbidden)
		return
	}
	used, _ := s.repo.BlobBytes(r.Context(), vault.ID)
	devices, _ := s.repo.ListDevices(r.Context(), vault.ID)
	commits, _ := s.repo.ListCommits(r.Context(), vault.ID, 30, time.Time{})
	views := make([]commitView, 0, len(commits))
	names := make(map[string]string, len(devices))
	for _, d := range devices {
		names[d.ID] = d.Name
	}
	for i := range commits {
		views = append(views, toCommitView(&commits[i], names))
	}
	userUsed, _ := s.repo.UserBlobBytes(r.Context(), vault.OwnerID)
	data := pageData{
		Title:         vault.Name,
		Vault:         vault,
		UsedBytes:     humanBytes(used),
		TotalUsed:     humanBytes(userUsed),
		Quota:         humanBytes(s.cfg.Limits.UserQuotaBytes),
		Devices:       devices,
		Commits:       views,
		InviteURL:     inviteURL,
		InviteBlocked: vaultInUse(vault, devices),
		Error:         message,
	}
	if !inviteExp.IsZero() {
		data.InviteExp = inviteExp.Local().Format("15:04")
	}
	s.render(w, r, "vault.html", data)
}

func (s *Server) pageInviteCreate(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	devices, _ := s.repo.ListDevices(r.Context(), vault.ID)
	if vaultInUse(vault, devices) {
		s.renderVault(w, r, "", time.Time{},
			"Ключ хранилища уже создан на устройстве. Новое устройство добавляйте из плагина: Настройки → Quick Sync → «Ссылка для нового устройства».")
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
		http.Error(w, "не удалось создать приглашение", http.StatusInternalServerError)
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "invite_create", vault.ID)
	link := s.cfg.Server.PublicURL + "/pair?v=" + vault.ID + "&t=" + token
	s.renderVault(w, r, link, invite.ExpiresAt, "")
}

func (s *Server) pageDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	vault, ok := s.vaultForUser(w, r)
	if !ok {
		return
	}
	device, err := s.repo.DeviceByID(r.Context(), r.PathValue("did"))
	if err != nil || device.VaultID != vault.ID {
		http.NotFound(w, r)
		return
	}
	_ = s.repo.RevokeDevice(r.Context(), device.ID, time.Now().UTC())
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "device_revoke", device.ID)
	http.Redirect(w, r, "/vaults/"+vault.ID, http.StatusSeeOther)
}

// ---------- админка ----------

func (s *Server) pageAdmin(w http.ResponseWriter, r *http.Request) {
	s.renderAdmin(w, r, "")
}

// renderAdmin собирает таблицу аккаунтов с расходом и лимитом.
func (s *Server) renderAdmin(w http.ResponseWriter, r *http.Request, message string) {
	users, err := s.repo.ListUsers(r.Context())
	if err != nil {
		http.Error(w, "не удалось прочитать аккаунты", http.StatusInternalServerError)
		return
	}
	rows := make([]adminUserRow, 0, len(users))
	var totalUsed int64
	for i := range users {
		user := &users[i]
		used, _ := s.repo.UserBlobBytes(r.Context(), user.ID)
		quota := s.userQuota(user)
		percent := 0
		if quota > 0 {
			percent = int(used * 100 / quota)
			if percent > 100 {
				percent = 100
			}
		}
		quotaGB := float64(quota) / float64(1<<30)
		quotaText := strconv.FormatFloat(quotaGB, 'f', 1, 64)
		if quotaGB == math.Trunc(quotaGB) {
			quotaText = strconv.FormatInt(int64(quotaGB), 10)
		}
		totalUsed += used
		rows = append(rows, adminUserRow{
			ID:         user.ID,
			Login:      user.Login,
			IsAdmin:    user.IsAdmin,
			Created:    user.CreatedAt.Local().Format("02.01.2006"),
			CreatedISO: user.CreatedAt.Format(time.RFC3339),
			Used:       humanBytes(used),
			UsedBytes:  used,
			Quota:      humanBytes(quota),
			QuotaBytes: quota,
			QuotaGB:    quotaGB,
			QuotaText:  quotaText,
			Percent:    percent,
		})
	}
	s.render(w, r, "admin.html", pageData{
		Title:      "Админка",
		AdminUsers: rows,
		AdminTotal: humanBytes(totalUsed),
		Quota:      humanBytes(s.cfg.Limits.UserQuotaBytes),
		Error:      message,
	})
}

// pageUserQuota сохраняет личный лимит пользователя.
func (s *Server) pageUserQuota(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	raw := strings.ReplaceAll(strings.TrimSpace(r.FormValue("quota_gb")), ",", ".")
	gb, err := strconv.ParseFloat(raw, 64)
	if err != nil || gb < 0 {
		http.Error(w, "лимит должен быть неотрицательным числом гигабайт", http.StatusBadRequest)
		return
	}
	user, err := s.repo.UserByID(r.Context(), r.PathValue("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	bytes := int64(gb * float64(1<<30))
	if err := s.repo.SetUserQuota(r.Context(), user.ID, bytes); err != nil {
		http.Error(w, "не удалось сохранить лимит", http.StatusInternalServerError)
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "user_quota", user.Login)
	http.Redirect(w, r, "/admin", http.StatusSeeOther)
}

func (s *Server) pageUserCreate(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "запрос отклонён", http.StatusForbidden)
		return
	}
	_, err := s.createUser(r, r.FormValue("login"), r.FormValue("password"), r.FormValue("is_admin") == "on")
	if err != nil {
		s.renderAdmin(w, r, err.Error())
		return
	}
	s.repo.Audit(r.Context(), userFrom(r.Context()).ID, "user_create", r.FormValue("login"))
	http.Redirect(w, r, "/admin", http.StatusSeeOther)
}

// ---------- утилиты ----------

func toCommitView(c *model.Commit, names map[string]string) commitView {
	var stats struct {
		Files     int `json:"files"`
		Added     int `json:"added"`
		Modified  int `json:"modified"`
		Deleted   int `json:"deleted"`
		Conflicts int `json:"conflicts"`
	}
	_ = json.Unmarshal([]byte(c.Stats), &stats)
	device := names[c.AuthorDevice]
	if device == "" {
		device = "устройство"
	}
	return commitView{
		ID:         shortID(c.ID),
		Device:     device,
		Created:    c.CreatedAt.Local().Format("02.01.2006 15:04"),
		CreatedISO: c.CreatedAt.Format(time.RFC3339),
		Files:     stats.Files,
		Added:     stats.Added,
		Modified:  stats.Modified,
		Deleted:   stats.Deleted,
		Conflicts: stats.Conflicts,
		Bytes:     humanBytes(c.BytesAdded),
		Parents:   len(c.Parents),
	}
}

func shortID(id string) string {
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return strconv.FormatInt(n, 10) + " Б"
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %s", float64(n)/float64(div), []string{"КБ", "МБ", "ГБ", "ТБ"}[exp])
}
