package cfgkit

import (
	"errors"
	"os"

	"go.yaml.in/yaml/v3"
)

func load[T any](path string, defaults T) (*T, error) {
	cfg := new(T)
	client, ok := any(cfg).(configurable)
	if !ok || client.configBase() == nil {
		return nil, errors.New("config must embed config_engine.ConfigKit by value")
	}

	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return createFromDefaults(path, defaults)
	}
	if err != nil {
		return nil, err
	}
	if err := decode(data, client); err != nil {
		return nil, err
	}
	return cfg, nil
}

func createFromDefaults[T any](path string, defaults T) (*T, error) {
	data, err := yaml.Marshal(defaults)
	if err != nil {
		return nil, err
	}
	cfg := new(T)
	if err := yaml.Unmarshal(data, cfg); err != nil {
		return nil, err
	}
	err = create(path, any(cfg).(configurable))
	if errors.Is(err, os.ErrExist) {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		cfg = new(T)
		if err := decode(data, any(cfg).(configurable)); err != nil {
			return nil, err
		}
		return cfg, nil
	}
	if err != nil {
		return nil, err
	}
	return cfg, nil
}
