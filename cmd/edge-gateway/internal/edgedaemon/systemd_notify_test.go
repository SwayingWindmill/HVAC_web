package edgedaemon

import (
	"net"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestNotifyStartupTimeoutExtendSendsUsecsAndIgnoresNonPositive(t *testing.T) {
	if err := NotifyStartupTimeoutExtend(0); err != nil {
		t.Fatalf("expected non-positive duration to no-op, got %v", err)
	}
	if err := NotifyStartupTimeoutExtend(-5 * time.Second); err != nil {
		t.Fatalf("expected negative duration to no-op, got %v", err)
	}
	if runtime.GOOS == "windows" {
		t.Skip("unixgram NOTIFY_SOCKET test requires POSIX")
	}

	sockPath := filepath.Join(t.TempDir(), "notify.sock")
	addr := &net.UnixAddr{Name: sockPath, Net: "unixgram"}
	conn, err := net.ListenUnixgram("unixgram", addr)
	if err != nil {
		t.Fatalf("ListenUnixgram: %v", err)
	}
	defer func() { _ = conn.Close() }()

	t.Setenv("NOTIFY_SOCKET", sockPath)
	if err := NotifyStartupTimeoutExtend(60 * time.Second); err != nil {
		t.Fatalf("NotifyStartupTimeoutExtend: %v", err)
	}

	buf := make([]byte, 128)
	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	n, err := conn.Read(buf)
	if err != nil {
		t.Fatalf("Read from notify socket: %v", err)
	}
	if got := string(buf[:n]); got != "EXTEND_TIMEOUT_USEC=60000000" {
		t.Fatalf("notify payload = %q, want %q", got, "EXTEND_TIMEOUT_USEC=60000000")
	}
}
