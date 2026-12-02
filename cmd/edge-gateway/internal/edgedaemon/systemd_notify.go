package edgedaemon

import (
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgelifeline"
)

func systemdNotifyReady() error {
	return edgelifeline.NotifyReady()
}

func systemdNotifyWatchdog() error {
	return edgelifeline.NotifyWatchdog()
}

func systemdNotifyStopping() error {
	return edgelifeline.NotifyStopping()
}

// NotifyStartupTimeoutExtend asks systemd to extend the service startup deadline
// during Type=notify initialization when cold-start state compaction takes longer
// than the host's DefaultTimeoutStartSec (e.g. 5s on EG8200 firmware).
func NotifyStartupTimeoutExtend(d time.Duration) error {
	return edgelifeline.NotifyStartupTimeoutExtend(d)
}

func notifySystemdSocket(socketPath, state string) error {
	return edgelifeline.NotifySocket(socketPath, state)
}
