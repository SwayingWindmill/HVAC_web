package edgelifeline

import (
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

const systemdNotifyTimeout = time.Second

// NotifyReady signals READY=1 to systemd when NOTIFY_SOCKET is set.
func NotifyReady() error {
	return systemdNotify("READY=1")
}

// NotifyWatchdog signals WATCHDOG=1 to systemd when NOTIFY_SOCKET is set.
func NotifyWatchdog() error {
	return systemdNotify("WATCHDOG=1")
}

// NotifyStopping signals STOPPING=1 to systemd when NOTIFY_SOCKET is set.
func NotifyStopping() error {
	return systemdNotify("STOPPING=1")
}

// NotifyStartupTimeoutExtend asks systemd to extend the service startup deadline
// during Type=notify initialization when cold-start initialization exceeds DefaultTimeoutStartSec.
func NotifyStartupTimeoutExtend(d time.Duration) error {
	if d <= 0 {
		return nil
	}
	usec := d.Microseconds()
	if usec <= 0 {
		return nil
	}
	return systemdNotify("EXTEND_TIMEOUT_USEC=" + strconv.FormatInt(usec, 10))
}

// WatchdogInterval returns the effective systemd watchdog interval from WATCHDOG_USEC
// or fallback when unset or invalid.
func WatchdogInterval(fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv("WATCHDOG_USEC"))
	if raw == "" {
		return fallback
	}
	usec, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || usec <= 0 {
		return fallback
	}
	return time.Duration(usec) * time.Microsecond
}

func systemdNotify(state string) error {
	return NotifySocket(os.Getenv("NOTIFY_SOCKET"), state)
}

// NotifySocket delivers a datagram message to a systemd unixgram socket path.
func NotifySocket(socketPath, state string) error {
	addr := strings.TrimSpace(socketPath)
	msg := strings.TrimSpace(state)
	if addr == "" || msg == "" {
		return nil
	}
	if (!strings.HasPrefix(addr, "/") && !strings.HasPrefix(addr, "@")) || len(addr) < 2 {
		return nil
	}
	conn, err := net.DialUnix("unixgram", nil, &net.UnixAddr{
		Name: addr,
		Net:  "unixgram",
	})
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetWriteDeadline(time.Now().Add(systemdNotifyTimeout))
	_, err = conn.Write([]byte(msg))
	return err
}
