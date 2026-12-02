//go:build !unix

package edgelifeline

import (
	"path/filepath"
	"strings"
	"sync"
)

var (
	inProcLockMu sync.Mutex
	inProcLocks  = make(map[string]*sync.Mutex)
)

func localPathMutex(path string) *sync.Mutex {
	cleaned := filepath.Clean(strings.TrimSpace(path))
	inProcLockMu.Lock()
	defer inProcLockMu.Unlock()
	m := inProcLocks[cleaned]
	if m == nil {
		m = &sync.Mutex{}
		inProcLocks[cleaned] = m
	}
	return m
}

// WithFileLock serializes execution per lockPath on non-Unix platforms.
func WithFileLock(lockPath string, fn func() error) error {
	trimmed := strings.TrimSpace(lockPath)
	if trimmed == "" {
		return fn()
	}
	m := localPathMutex(trimmed)
	m.Lock()
	defer m.Unlock()
	return fn()
}
