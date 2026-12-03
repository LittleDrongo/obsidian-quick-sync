package cfgkit

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type testConfig struct {
	ConfigKit `yaml:"-"`

	Name string `yaml:"name" head:"Имя сервиса"`
	Port int    `yaml:"port" line:"Порт"`
}

func (c *testConfig) Validate() error {
	if c.Port <= 0 {
		return errors.New("port должен быть больше нуля")
	}
	return nil
}

func TestLoadCreatesFileFromDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := Load(path, testConfig{Name: "portal", Port: 8080})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Name != "portal" || cfg.Port != 8080 {
		t.Fatalf("unexpected config: %+v", cfg)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read created file: %v", err)
	}
	for _, want := range []string{"Имя сервиса", "name: portal", "port: 8080"} {
		if !strings.Contains(string(data), want) {
			t.Fatalf("file does not contain %q:\n%s", want, data)
		}
	}
}

func TestLoadReadsExistingFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte("name: prod\nport: 9090\n"), 0o600); err != nil {
		t.Fatalf("write file: %v", err)
	}

	cfg, err := Load(path, testConfig{Name: "portal", Port: 8080})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Name != "prod" || cfg.Port != 9090 {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestLoadValidatesDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")

	if _, err := Load(path, testConfig{Name: "portal"}); err == nil {
		t.Fatal("expected validation error for zero port")
	}
}

func TestSaveWritesChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := Load(path, testConfig{Name: "portal", Port: 8080})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	cfg.Name = "portal-prod"
	if err := cfg.Save(); err != nil {
		t.Fatalf("Save: %v", err)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read file: %v", err)
	}
	if !strings.Contains(string(data), "name: portal-prod") {
		t.Fatalf("file was not updated:\n%s", data)
	}
}

func TestReloadPicksUpFileChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := Load(path, testConfig{Name: "portal", Port: 8080})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	if err := os.WriteFile(path, []byte("name: reloaded\nport: 9090\n"), 0o600); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := cfg.Reload(); err != nil {
		t.Fatalf("Reload: %v", err)
	}
	if cfg.Name != "reloaded" || cfg.Port != 9090 {
		t.Fatalf("unexpected config after reload: %+v", cfg)
	}
}

func TestSaveRejectsCopiedConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")

	cfg, err := Load(path, testConfig{Name: "portal", Port: 8080})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	copied := *cfg
	if err := copied.Save(); err == nil {
		t.Fatal("expected error when saving a copied config")
	}
}
