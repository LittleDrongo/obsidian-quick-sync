package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"quicksync/internal/blob"
	"quicksync/internal/config"
	"quicksync/internal/database"
	"quicksync/internal/storage"
)

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	dir := t.TempDir()

	db, err := database.New(database.DriverSQLite, filepath.Join(dir, "test.db"), 1)
	if err != nil {
		t.Fatalf("database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	store, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatalf("blob: %v", err)
	}

	cfg := config.Defaults()
	cfg.Server.PublicURL = "https://sync.test"

	server, err := New(&cfg, storage.New(db.DB), store, "test")
	if err != nil {
		t.Fatalf("api: %v", err)
	}
	ts := httptest.NewServer(server.Handler())
	t.Cleanup(ts.Close)
	return ts
}

func newClient(t *testing.T, followRedirects bool) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatalf("jar: %v", err)
	}
	client := &http.Client{Jar: jar}
	if !followRedirects {
		client.CheckRedirect = func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}
	return client
}

func do(t *testing.T, client *http.Client, method, rawURL string, body []byte, headers map[string]string) *http.Response {
	t.Helper()
	request, err := http.NewRequest(method, rawURL, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s: %v", method, rawURL, err)
	}
	if response == nil {
		// net/http не документирует такой случай, но без тела ответа
		// проверки ниже упадут с непонятным nil pointer.
		t.Fatalf("%s %s: пустой ответ", method, rawURL)
	}
	return response
}

func decode(t *testing.T, response *http.Response) map[string]any {
	t.Helper()
	defer func() { _ = response.Body.Close() }()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	var parsed map[string]any
	if len(data) > 0 {
		if err := json.Unmarshal(data, &parsed); err != nil {
			t.Fatalf("json: %v (body %q)", err, string(data))
		}
	}
	return parsed
}

func expectStatus(t *testing.T, response *http.Response, want int) {
	t.Helper()
	if response.StatusCode != want {
		body, _ := io.ReadAll(response.Body)
		_ = response.Body.Close()
		t.Fatalf("СЃС‚Р°С‚СѓСЃ %d, РѕР¶РёРґР°Р»СЃСЏ %d (С‚РµР»Рѕ %q)", response.StatusCode, want, string(body))
	}
}

func form(t *testing.T, client *http.Client, rawURL string, values url.Values) *http.Response {
	t.Helper()
	return do(t, client, http.MethodPost, rawURL, []byte(values.Encode()), map[string]string{
		"Content-Type": "application/x-www-form-urlencoded",
	})
}

func postJSON(t *testing.T, client *http.Client, rawURL string, payload any, headers map[string]string) *http.Response {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	merged := map[string]string{"Content-Type": "application/json"}
	for key, value := range headers {
		merged[key] = value
	}
	return do(t, client, http.MethodPost, rawURL, body, merged)
}

func TestSetupVaultPairCommit(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"admin"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "Р—Р°РјРµС‚РєРё"}, nil)
	expectStatus(t, response, http.StatusCreated)
	vault := decode(t, response)
	vaultID, _ := vault["vault"].(map[string]any)["id"].(string)
	if vaultID == "" {
		t.Fatal("РЅРµС‚ id С…СЂР°РЅРёР»РёС‰Р°")
	}

	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	invite := decode(t, response)
	token, _ := invite["token"].(string)
	if token == "" {
		t.Fatal("РЅРµС‚ С‚РѕРєРµРЅР° РїСЂРёРіР»Р°С€РµРЅРёСЏ")
	}

	// Р”Рѕ СЃРїР°СЂРёРІР°РЅРёСЏ РєР»СЋС‡Р° РЅРµС‚ вЂ” РєРѕРЅРІРµСЂС‚ РѕС‚РґР°РІР°С‚СЊ РЅРµС‡РµРіРѕ.
	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/public/vaults/"+vaultID+"/key?t="+token, nil, nil)
	expectStatus(t, response, http.StatusNotFound)
	_ = response.Body.Close()

	pairBody := map[string]string{
		"invite":       token,
		"device_name":  "РўРµСЃС‚",
		"kdf":          `{"alg":"argon2id","salt":"AAAA","m":1024,"t":1,"p":1,"v":1}`,
		"key_envelope": `{"v":1,"nonce":"AAAA","ct":"AAAA"}`,
	}
	response = postJSON(t, client, ts.URL+"/api/v1/pair", pairBody, nil)
	expectStatus(t, response, http.StatusCreated)
	paired := decode(t, response)
	deviceToken, _ := paired["device_token"].(string)
	deviceID, _ := paired["device_id"].(string)
	if deviceToken == "" || deviceID == "" {
		t.Fatal("СЃРїР°СЂРёРІР°РЅРёРµ РЅРµ РІРµСЂРЅСѓР»Рѕ С‚РѕРєРµРЅ")
	}

	// РџРѕРІС‚РѕСЂРЅРѕРµ РёСЃРїРѕР»СЊР·РѕРІР°РЅРёРµ РїСЂРёРіР»Р°С€РµРЅРёСЏ Р·Р°РїСЂРµС‰РµРЅРѕ.
	response = postJSON(t, client, ts.URL+"/api/v1/pair", pairBody, nil)
	expectStatus(t, response, http.StatusUnauthorized)
	_ = response.Body.Close()

	// РўРµРїРµСЂСЊ РєРѕРЅРІРµСЂС‚ РґРѕСЃС‚СѓРїРµРЅ.
	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/public/vaults/"+vaultID+"/key?t="+token, nil, nil)
	expectStatus(t, response, http.StatusNotFound) // РїСЂРёРіР»Р°С€РµРЅРёРµ СѓР¶Рµ РёР·СЂР°СЃС…РѕРґРѕРІР°РЅРѕ
	_ = response.Body.Close()

	auth := map[string]string{"Authorization": "Bearer " + deviceToken}

	manifest := uploadBlob(t, ts, client, vaultID, auth, []byte(`{"v":1,"files":{}}`))

	commitBody := map[string]any{
		"id":          "01a00000-0000-7000-8000-000000000001",
		"parents":     []string{},
		"manifest":    manifest,
		"stats":       map[string]any{"files": 0},
		"bytes_added": 0,
	}
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/commits", commitBody, auth)
	expectStatus(t, response, http.StatusCreated)
	commit := decode(t, response)
	commitID, _ := commit["commit"].(map[string]any)["id"].(string)
	if commitID == "" {
		t.Fatal("РєРѕРјРјРёС‚ РЅРµ СЃРѕР·РґР°РЅ")
	}

	// РџРѕРІС‚РѕСЂРЅС‹Р№ Р·Р°РїСЂРѕСЃ РёРґРµРјРїРѕС‚РµРЅС‚РµРЅ.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/commits", commitBody, auth)
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	// Р’С‚РѕСЂРѕРµ СѓСЃС‚СЂРѕР№СЃС‚РІРѕ.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	secondInvite := decode(t, response)
	secondToken, _ := secondInvite["token"].(string)

	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":      secondToken,
		"device_name": "Р’С‚РѕСЂРѕР№",
	}, nil)
	expectStatus(t, response, http.StatusCreated)
	secondPaired := decode(t, response)
	secondAuth := map[string]string{"Authorization": "Bearer " + secondPaired["device_token"].(string)}

	// Р“РѕР»РѕРІР° СѓРµС…Р°Р»Р°: СЃС‚Р°СЂС‹Р№ СЂРѕРґРёС‚РµР»СЊ РґР°С‘С‚ 409.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/commits", map[string]any{
		"id":       "01a00000-0000-7000-8000-000000000002",
		"parents":  []string{},
		"manifest": manifest,
		"stats":    map[string]any{},
	}, secondAuth)
	expectStatus(t, response, http.StatusConflict)
	conflict := decode(t, response)
	if conflict["head"] != commitID {
		t.Fatalf("РІ РєРѕРЅС„Р»РёРєС‚Рµ РѕР¶РёРґР°Р»Р°СЃСЊ РіРѕР»РѕРІР° %s, РїРѕР»СѓС‡РµРЅРѕ %v", commitID, conflict["head"])
	}

	// РљРѕСЂСЂРµРєС‚РЅС‹Р№ merge-РєРѕРјРјРёС‚ СЃРѕ РІС‚РѕСЂС‹Рј СЂРѕРґРёС‚РµР»РµРј.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/commits", map[string]any{
		"id":       "01a00000-0000-7000-8000-000000000003",
		"parents":  []string{commitID},
		"manifest": manifest,
		"stats":    map[string]any{"files": 0},
	}, secondAuth)
	expectStatus(t, response, http.StatusCreated)
	_ = response.Body.Close()

	// Р–СѓСЂРЅР°Р» РІРёРґРµРЅ РїР°РЅРµР»Рё.
	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID+"/journal", nil, nil)
	expectStatus(t, response, http.StatusOK)
	journal := decode(t, response)
	if commits, _ := journal["commits"].([]any); len(commits) != 2 {
		t.Fatalf("РІ Р¶СѓСЂРЅР°Р»Рµ %d РєРѕРјРјРёС‚РѕРІ, РѕР¶РёРґР°Р»РѕСЃСЊ 2", len(commits))
	}

	// РћС‚Р·С‹РІ СѓСЃС‚СЂРѕР№СЃС‚РІР° Р·Р°РєСЂС‹РІР°РµС‚ РґРѕСЃС‚СѓРї.
	response = do(t, client, http.MethodDelete, ts.URL+"/api/v1/vaults/"+vaultID+"/devices/"+deviceID, nil, nil)
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID+"/head", nil, auth)
	expectStatus(t, response, http.StatusUnauthorized)
	_ = response.Body.Close()
}

func uploadBlob(t *testing.T, ts *httptest.Server, client *http.Client, vaultID string, headers map[string]string, data []byte) string {
	t.Helper()
	hash := sha256Hex(data)
	response := do(t, client, http.MethodPut,
		ts.URL+"/api/v1/vaults/"+vaultID+"/blobs/"+hash, data, headers)
	expectStatus(t, response, http.StatusCreated)
	_ = response.Body.Close()
	return hash
}

func TestVaultRenameUsageDelete(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"admin"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "old"}, nil)
	expectStatus(t, response, http.StatusCreated)
	vault := decode(t, response)
	vaultID := vault["vault"].(map[string]any)["id"].(string)

	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	invite := decode(t, response)
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":      invite["token"].(string),
		"device_name": "dev",
	}, nil)
	expectStatus(t, response, http.StatusCreated)
	paired := decode(t, response)
	auth := map[string]string{"Authorization": "Bearer " + paired["device_token"].(string)}

	// Переименование владельцем.
	response = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/vaults/"+vaultID,
		map[string]string{"name": "renamed"}, nil)
	expectStatus(t, response, http.StatusOK)
	renamed := decode(t, response)
	if renamed["vault"].(map[string]any)["name"] != "renamed" {
		t.Fatalf("имя не изменилось: %v", renamed)
	}

	// Расход виден устройству.
	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID+"/usage", nil, auth)
	expectStatus(t, response, http.StatusOK)
	usage := decode(t, response)
	if usage["quota_bytes"].(float64) <= 0 {
		t.Fatalf("квота не отдана: %v", usage)
	}

	// Личный лимит из админки подхватывается в usage.
	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/me", nil, nil)
	expectStatus(t, response, http.StatusOK)
	me := decode(t, response)
	adminID := me["user"].(map[string]any)["id"].(string)
	response = doJSON(t, client, http.MethodPut, ts.URL+"/api/v1/users/"+adminID,
		map[string]int64{"quota_bytes": 5 << 30}, nil)
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID+"/usage", nil, auth)
	expectStatus(t, response, http.StatusOK)
	usage = decode(t, response)
	if usage["quota_bytes"].(float64) != float64(5<<30) {
		t.Fatalf("личный лимит не применился: %v", usage["quota_bytes"])
	}

	// Удаление владельцем.
	response = do(t, client, http.MethodDelete, ts.URL+"/api/v1/vaults/"+vaultID, nil, nil)
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID, nil, nil)
	expectStatus(t, response, http.StatusNotFound)
	_ = response.Body.Close()
}

func doJSON(t *testing.T, client *http.Client, method, rawURL string, payload any, headers map[string]string) *http.Response {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	merged := map[string]string{"Content-Type": "application/json"}
	for key, value := range headers {
		merged[key] = value
	}
	return do(t, client, method, rawURL, body, merged)
}

func TestPasswordlessPairAndDeviceInvite(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"admin"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "vault"}, nil)
	expectStatus(t, response, http.StatusCreated)
	vault := decode(t, response)
	vaultID := vault["vault"].(map[string]any)["id"].(string)

	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	invite := decode(t, response)

	// Без KDF и конверта: хранилище остаётся без пароля, ключ живёт на устройствах.
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":      invite["token"].(string),
		"device_name": "Laptop",
	}, nil)
	expectStatus(t, response, http.StatusCreated)
	paired := decode(t, response)
	auth := map[string]string{"Authorization": "Bearer " + paired["device_token"].(string)}

	// Подключённое устройство выпускает приглашение для следующего.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, auth)
	expectStatus(t, response, http.StatusCreated)
	deviceInvite := decode(t, response)
	if deviceInvite["url"] == "" {
		t.Fatal("устройство не получило ссылку-приглашение")
	}
}

func TestPublicVaultRequiresKey(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"admin"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "vault"}, nil)
	expectStatus(t, response, http.StatusCreated)
	vault := decode(t, response)
	vaultID := vault["vault"].(map[string]any)["id"].(string)

	// У нового хранилища ключа нет: ссылка без ключа допустима.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	invite := decode(t, response)
	token := invite["token"].(string)

	public := getJSON(t, client, ts.URL+"/api/v1/public/vaults/"+vaultID+"?t="+url.QueryEscape(token))
	if public["requires_key"] != false {
		t.Fatalf("у нового хранилища requires_key = %v", public["requires_key"])
	}

	// Первое устройство подключается без конверта: ключ создаётся у него.
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":      token,
		"device_name": "first",
	}, nil)
	expectStatus(t, response, http.StatusCreated)
	paired := decode(t, response)
	auth := map[string]string{"Authorization": "Bearer " + paired["device_token"].(string)}

	// После подключения устройства панельная ссылка без ключа уже не подойдёт.
	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, auth)
	expectStatus(t, response, http.StatusCreated)
	secondInvite := decode(t, response)
	secondToken := secondInvite["token"].(string)

	public = getJSON(t, client, ts.URL+"/api/v1/public/vaults/"+vaultID+"?t="+url.QueryEscape(secondToken))
	if public["requires_key"] != true {
		t.Fatalf("у подключённого хранилища requires_key = %v", public["requires_key"])
	}

	// Задать ключ заново нельзя: старые данные остались бы за прежним ключом.
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":       secondToken,
		"device_name":  "second",
		"kdf":          `{"alg":"argon2id","salt":"AAAA","m":1024,"t":1,"p":1,"v":1}`,
		"key_envelope": `{"v":1,"nonce":"AAAA","ct":"AAAA"}`,
	}, nil)
	expectStatus(t, response, http.StatusConflict)
	_ = response.Body.Close()
}

func TestDeviceSelfRevoke(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"admin"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "vault"}, nil)
	expectStatus(t, response, http.StatusCreated)
	vault := decode(t, response)
	vaultID := vault["vault"].(map[string]any)["id"].(string)

	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	expectStatus(t, response, http.StatusCreated)
	invite := decode(t, response)
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":      invite["token"].(string),
		"device_name": "phantom",
	}, nil)
	expectStatus(t, response, http.StatusCreated)
	paired := decode(t, response)
	auth := map[string]string{"Authorization": "Bearer " + paired["device_token"].(string)}

	// Устройство может отозвать само себя: так клиент убирает фантом после
	// неудачной проверки ключа.
	response = do(t, client, http.MethodDelete, ts.URL+"/api/v1/vaults/"+vaultID+"/devices/self", nil, auth)
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	response = do(t, client, http.MethodGet, ts.URL+"/api/v1/vaults/"+vaultID+"/head", nil, auth)
	expectStatus(t, response, http.StatusUnauthorized)
	_ = response.Body.Close()
}

func getJSON(t *testing.T, client *http.Client, rawURL string) map[string]any {
	t.Helper()
	response := do(t, client, http.MethodGet, rawURL, nil, nil)
	expectStatus(t, response, http.StatusOK)
	return decode(t, response)
}

func TestLoginWithoutEmail(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)

	response := form(t, client, ts.URL+"/setup", url.Values{
		"login":    {"tester"},
		"password": {"password123"},
	})
	expectStatus(t, response, http.StatusOK)
	_ = response.Body.Close()

	// Отдельный клиент без cookie: входим логином, а не почтой.
	fresh := newClient(t, true)
	response = postJSON(t, fresh, ts.URL+"/api/v1/auth/login", map[string]string{
		"login":    "tester",
		"password": "password123",
	}, nil)
	expectStatus(t, response, http.StatusOK)
	me := decode(t, response)
	if user, _ := me["user"].(map[string]any); user["login"] != "tester" {
		t.Fatalf("в ответе логин %v", me["user"])
	}

	response = postJSON(t, fresh, ts.URL+"/api/v1/auth/login", map[string]string{
		"login":    "tester",
		"password": "wrong-password",
	}, nil)
	expectStatus(t, response, http.StatusUnauthorized)
	_ = response.Body.Close()
}

func TestBlobHashMismatch(t *testing.T) {
	ts := newTestServer(t)
	client := newClient(t, true)
	form(t, client, ts.URL+"/setup", url.Values{"login": {"a@b.c"}, "password": {"password123"}}).Body.Close()

	response := postJSON(t, client, ts.URL+"/api/v1/vaults", map[string]string{"name": "v"}, nil)
	vault := decode(t, response)
	vaultID := vault["vault"].(map[string]any)["id"].(string)

	response = postJSON(t, client, ts.URL+"/api/v1/vaults/"+vaultID+"/invites", nil, nil)
	invite := decode(t, response)
	response = postJSON(t, client, ts.URL+"/api/v1/pair", map[string]string{
		"invite":       invite["token"].(string),
		"device_name":  "d",
		"kdf":          "{}",
		"key_envelope": "{}",
	}, nil)
	paired := decode(t, response)
	auth := map[string]string{"Authorization": "Bearer " + paired["device_token"].(string)}

	// РҐСЌС€ РЅРµ СЃРѕРІРїР°РґР°РµС‚ СЃ С‚РµР»РѕРј вЂ” 400.
	badHash := strings.Repeat("a", 64)
	response = do(t, client, http.MethodPut, ts.URL+"/api/v1/vaults/"+vaultID+"/blobs/"+badHash, []byte("data"), auth)
	expectStatus(t, response, http.StatusBadRequest)
	_ = response.Body.Close()
}

