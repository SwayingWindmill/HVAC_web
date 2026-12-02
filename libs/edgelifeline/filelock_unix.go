//go:build unix

package edgelifeline

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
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

// WithFileLock serializes execution across goroutines and OS processes using an exclusive advisory flock.
func WithFileLock(lockPath string, fn func() error) error {
	trimmed := strings.TrimSpace(lockPath)
	if trimmed == "" {
		return fn()
	}
	m := localPathMutex(trimmed)
	m.Lock()
	defer m.Unlock()

	if err := os.MkdirAll(filepath.Dir(trimmed), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(trimmed, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }()
	return fn()
}
