// Package blob хранит шифртекст на диске: content-addressed, атомарная запись.
package blob

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// ErrHashMismatch — тело не совпало с заявленным хэшем.
var ErrHashMismatch = errors.New("blob: hash mismatch")

// ErrTooLarge — превышен лимит размера.
var ErrTooLarge = errors.New("blob: too large")

// Store — файловое хранилище блобов.
type Store struct {
	root string
}

// New создаёт каталог блобов, если его нет.
func New(root string) (*Store, error) {
	if root == "" {
		return nil, errors.New("blob: empty root")
	}
	if err := os.MkdirAll(root, 0o750); err != nil {
		return nil, err
	}
	return &Store{root: root}, nil
}

// ValidHash проверяет, что строка похожа на sha256 в hex.
func ValidHash(hash string) bool {
	if len(hash) != 64 {
		return false
	}
	_, err := hex.DecodeString(hash)
	return err == nil
}

func (s *Store) path(hash string) string {
	return filepath.Join(s.root, hash[0:2], hash[2:4], hash)
}

// Exists сообщает, есть ли блоб.
func (s *Store) Exists(hash string) bool {
	if !ValidHash(hash) {
		return false
	}
	st, err := os.Stat(s.path(hash))
	if err != nil {
		return false
	}
	return st.Mode().IsRegular()
}

// Open открывает блоб на чтение.
func (s *Store) Open(hash string) (*os.File, error) {
	if !ValidHash(hash) {
		return nil, os.ErrNotExist
	}
	return os.Open(s.path(hash))
}

// Delete удаляет блоб; используется при откате после превышения квоты.
func (s *Store) Delete(hash string) error {
	if !ValidHash(hash) {
		return nil
	}
	err := os.Remove(s.path(hash))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Put принимает поток, проверяет его хэш и атомарно кладёт на диск.
// Если блоб уже есть — данные отбрасываются, но поток дочитывается.
func (s *Store) Put(hash string, r io.Reader, maxSize int64) (int64, error) {
	if !ValidHash(hash) {
		return 0, ErrHashMismatch
	}
	final := s.path(hash)
	if st, err := os.Stat(final); err == nil && st.Mode().IsRegular() {
		n, _ := io.Copy(io.Discard, r)
		return n, nil
	}
	if err := os.MkdirAll(filepath.Dir(final), 0o750); err != nil {
		return 0, err
	}

	tmp, err := os.CreateTemp(filepath.Dir(final), ".tmp-*")
	if err != nil {
		return 0, err
	}
	tmpName := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}()

	hasher := sha256.New()
	limited := io.LimitReader(r, maxSize+1)
	size, err := io.Copy(io.MultiWriter(tmp, hasher), limited)
	if err != nil {
		return size, err
	}
	if size > maxSize {
		return size, ErrTooLarge
	}
	if got := hex.EncodeToString(hasher.Sum(nil)); got != hash {
		return size, fmt.Errorf("%w: ожидался %s, получен %s", ErrHashMismatch, hash, got)
	}
	if err := tmp.Sync(); err != nil {
		return size, err
	}
	if err := tmp.Close(); err != nil {
		return size, err
	}
	if err := os.Chmod(tmpName, 0o640); err != nil {
		return size, err
	}
	if err := os.Rename(tmpName, final); err != nil {
		return size, err
	}
	return size, nil
}
