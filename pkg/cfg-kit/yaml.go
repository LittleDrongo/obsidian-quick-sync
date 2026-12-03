package cfgkit

import (
	"reflect"

	"go.yaml.in/yaml/v3"
)

func decode(data []byte, cfg configurable) error {
	if err := yaml.Unmarshal(data, cfg); err != nil {
		return err
	}
	return cfg.Validate()
}

func marshal(cfg configurable) ([]byte, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	var node yaml.Node
	if err := node.Encode(cfg); err != nil {
		return nil, err
	}
	if err := addComments(&node, reflect.TypeOf(cfg)); err != nil {
		return nil, err
	}
	return yaml.Marshal(&node)
}
