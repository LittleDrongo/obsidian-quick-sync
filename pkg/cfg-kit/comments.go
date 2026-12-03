package cfgkit

import (
	"fmt"
	"reflect"
	"strings"

	"go.yaml.in/yaml/v3"
)

func addComments(node *yaml.Node, typ reflect.Type) error {
	if typ == nil {
		return nil
	}
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	switch typ.Kind() {
	case reflect.Slice, reflect.Array:
		if node.Kind == yaml.SequenceNode {
			for _, child := range node.Content {
				if err := addComments(child, typ.Elem()); err != nil {
					return err
				}
			}
		}
	case reflect.Map:
		if node.Kind == yaml.MappingNode {
			for i := 1; i < len(node.Content); i += 2 {
				if err := addComments(node.Content[i], typ.Elem()); err != nil {
					return err
				}
			}
		}
	case reflect.Struct:
		if node.Kind != yaml.MappingNode {
			return nil
		}
		commented := make(map[string]bool)
		for i := 0; i < typ.NumField(); i++ {
			field := typ.Field(i)
			parts := strings.Split(field.Tag.Get("yaml"), ",")
			if !field.IsExported() || parts[0] == "-" {
				continue
			}
			if strings.Contains(","+field.Tag.Get("yaml")+",", ",inline,") {
				if field.Tag.Get("commented") == "true" {
					return fmt.Errorf("%s: commented cannot be used with yaml inline", field.Name)
				}
				if err := addComments(node, field.Type); err != nil {
					return err
				}
				continue
			}
			name := parts[0]
			if name == "" {
				name = strings.ToLower(field.Name)
			}
			switch field.Tag.Get("commented") {
			case "true":
				commented[name] = true
			case "", "false":
			default:
				return fmt.Errorf("%s: commented must be true or false", field.Name)
			}
			for j := 0; j < len(node.Content); j += 2 {
				key, value := node.Content[j], node.Content[j+1]
				if key.Value != name {
					continue
				}
				key.HeadComment = joinComments(key.HeadComment, field.Tag.Get("head"))
				if value.Kind == yaml.MappingNode || value.Kind == yaml.SequenceNode {
					key.LineComment = field.Tag.Get("line")
				} else {
					value.LineComment = field.Tag.Get("line")
				}
				if err := addComments(value, field.Type); err != nil {
					return err
				}
				break
			}
		}
		return commentFields(node, commented)
	}
	return nil
}

func commentFields(node *yaml.Node, commented map[string]bool) error {
	var pending string
	content := make([]*yaml.Node, 0, len(node.Content))
	for i := 0; i < len(node.Content); i += 2 {
		key, value := node.Content[i], node.Content[i+1]
		if commented[key.Value] {
			data, err := yaml.Marshal(&yaml.Node{Kind: yaml.MappingNode, Content: []*yaml.Node{key, value}})
			if err != nil {
				return err
			}
			pending = joinComments(pending, strings.TrimRight(string(data), "\n"))
			continue
		}
		key.HeadComment = joinComments(pending, key.HeadComment)
		pending = ""
		content = append(content, key, value)
	}
	node.Content = content
	if len(content) == 0 {
		node.HeadComment = joinComments(node.HeadComment, pending)
	} else {
		lastKey := content[len(content)-2]
		lastKey.FootComment = joinComments(lastKey.FootComment, pending)
	}
	return nil
}

func joinComments(first, second string) string {
	if first == "" {
		return second
	}
	if second == "" {
		return first
	}
	return first + "\n" + second
}
