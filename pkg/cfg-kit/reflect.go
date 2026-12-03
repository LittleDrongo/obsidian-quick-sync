package cfgkit

import "reflect"

func applyConfig(dst, src reflect.Value) {
	baseType := reflect.TypeFor[ConfigKit]()
	baseInterface := reflect.TypeFor[interface{ configBase() *ConfigKit }]()
	for i := 0; i < dst.NumField(); i++ {
		field := dst.Field(i)
		if !field.CanSet() || field.Type() == baseType {
			continue
		}
		if field.Kind() == reflect.Struct && field.Addr().Type().Implements(baseInterface) {
			applyConfig(field, src.Field(i))
		} else {
			field.Set(src.Field(i))
		}
	}
}
