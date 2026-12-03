package cfgkit

import (
	"errors"
	"path/filepath"
	"reflect"
	"sync"
)

// head:"Надстрочный комментарий"
// line:"Строчный комментарий"
// commented:"true" — вывести всё поле как закомментированный пример.
// При omitempty пустое поле пропускается вместе с примером.

type ConfigKit struct {
	state *configEngine
}

type configurable interface {
	configBase() *ConfigKit
	Validate() error
}

type configEngine struct {
	mu     sync.Mutex
	path   string
	owner  configurable
	reload func() error
}

func (cfg *ConfigKit) configBase() *ConfigKit {
	return cfg
}

func Load[T any](path string, defaults T) (*T, error) {
	if path == "" {
		return nil, errors.New("config path is empty")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	cfg, err := load(path, defaults)
	if err != nil {
		return nil, err
	}
	bind(cfg, path, defaults)
	return cfg, nil
}

func bind[T any](cfg *T, path string, defaults T) {
	client := any(cfg).(configurable)
	client.configBase().state = &configEngine{
		path:  path,
		owner: client,
		reload: func() error {
			next, err := load(path, defaults)
			if err != nil {
				return err
			}
			applyConfig(reflect.ValueOf(cfg).Elem(), reflect.ValueOf(next).Elem())
			return nil
		},
	}
}

func (cfg *ConfigKit) Reload() error {
	state, err := cfg.loadedState()
	if err != nil {
		return err
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	return state.reload()
}

func (cfg *ConfigKit) Save() error {
	state, err := cfg.loadedState()
	if err != nil {
		return err
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	data, err := marshal(state.owner)
	if err != nil {
		return err
	}
	return replaceFile(state.path, data)
}

func (cfg *ConfigKit) loadedState() (*configEngine, error) {
	if cfg == nil || cfg.state == nil {
		return nil, errors.New("config is not initialized: use Load first")
	}
	if cfg.state.owner.configBase() != cfg {
		return nil, errors.New("config was copied after Load: use the original pointer")
	}
	return cfg.state, nil
}
