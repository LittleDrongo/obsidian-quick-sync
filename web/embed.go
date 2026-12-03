// Package web содержит встроенные шаблоны и статику панели.
package web

import "embed"

// FS — шаблоны и стили, вшитые в бинарник.
//
//go:embed templates/*.html static/*
var FS embed.FS
