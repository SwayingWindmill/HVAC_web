package edgedaemon

import (
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

const systemdNotifyTimeout = time.Second

func systemdNotifyReady() error {
	return systemdNotify("READY=1")
}

func systemdNotifyWatchdog() error {
	return systemdNotify("WATCHDOG=1")
}

func systemdNotifyStopping() error {
	return systemdNotify("STOPPING=1")
}

// NotifyStartupTimeoutExtend asks systemd to extend the service startup deadline
// during Type=notify initialization when cold-start state compaction takes longer
// than the host's DefaultTimeoutStartSec (e.g. 5s on EG8200 firmware).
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

func systemdNotify(state string) error {
	return notifySystemdSocket(os.Getenv("NOTIFY_SOCKET"), state)
}

func notifySystemdSocket(socketPath, state string) error {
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
