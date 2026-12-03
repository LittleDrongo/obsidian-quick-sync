// Package buildinfo хранит версию и метаданные сборки.
//
// Значения по умолчанию работают при обычном `go build`. Сборочные скрипты
// могут переопределить их линкером:
//
//	go build -ldflags "-X quicksync/internal/buildinfo.buildVersion=1.0.0"
package buildinfo

import "strconv"

var (
	buildVersion     = "dev"
	buildCommitHash  = ""
	buildCommitShort = ""
	buildCommitDate  = ""
	buildDirty       = "false"
	buildTime        = ""
	buildRepository  = ""
)

// Info — снимок метаданных сборки.
type Info struct {
	Version    string
	Commit     string
	Short      string
	CommitDate string
	Dirty      bool
	BuildTime  string
	Repository string
}

// Snapshot возвращает текущие метаданные.
func Snapshot() Info {
	dirty, _ := strconv.ParseBool(buildDirty)
	return Info{
		Version:    buildVersion,
		Commit:     buildCommitHash,
		Short:      buildCommitShort,
		CommitDate: buildCommitDate,
		Dirty:      dirty,
		BuildTime:  buildTime,
		Repository: buildRepository,
	}
}
