package edgedaemon

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgecontrol"
	"github.com/quanlaihe/hvac-web/libs/mqttclient"
)

const (
	watchdogHeartbeatInterval = 10 * time.Second
	watchdogMaxCycleStall     = 90 * time.Second
	maxCorruptStateBackups    = 3
	initialMQTTStartupRetry   = 5 * time.Second
	maxMQTTStartupRetry       = 60 * time.Second
)

func (d *Daemon) getMQTTSession() *mqttclient.SharedSession {
	if d == nil {
		return nil
	}
	return d.mqttSession.Load()
}

func (d *Daemon) swapMQTTSession(next *mqttclient.SharedSession) *mqttclient.SharedSession {
	if d == nil {
		return nil
	}
	return d.mqttSession.Swap(next)
}

func (d *Daemon) storeMQTTSessionIfOpen(sess *mqttclient.SharedSession) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return false
	}
	d.mqttSession.Store(sess)
	return true
}

func (d *Daemon) runMQTTStartupAndMaintenanceLoop(ctx context.Context) {
	if d == nil {
		return
	}
	if d.getMQTTSession() == nil {
		if !ensureMQTTSessionWithRetry(ctx, initialMQTTStartupRetry, maxMQTTStartupRetry, d.logger, d.startMQTTSession) {
			return
		}
	}
	d.runMQTTMaintenanceLoop(ctx)
}

func ensureMQTTSessionWithRetry(
	ctx context.Context,
	initialDelay time.Duration,
	maxDelay time.Duration,
	logger *slog.Logger,
	attemptFn func(context.Context) error,
) bool {
	delay := initialDelay
	if delay <= 0 {
		delay = time.Millisecond
	}
	if maxDelay < delay {
		maxDelay = delay
	}
	for {
		if ctx.Err() != nil {
			return false
		}
		if err := attemptFn(ctx); err == nil {
			return true
		} else if logger != nil && ctx.Err() == nil {
			logger.Warn("edge_mqtt_startup_retry_failed", "error", err.Error(), "retry_in", delay.String())
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-timer.C:
			delay = min(delay*2, maxDelay)
		}
	}
}

func (d *Daemon) runWatchdogLoop(ctx context.Context) {
	ticker := time.NewTicker(watchdogHeartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			lastNano := d.lastCycleProgress.Load()
			if lastNano <= 0 {
				continue
			}
			if d.now().UTC().Sub(time.Unix(0, lastNano)) <= watchdogMaxCycleStall {
				_ = systemdNotifyWatchdog()
			}
		}
	}
}

func openSpoolResilient(stateDir string, maxBytes int64, now time.Time, logger *slog.Logger) (*GradedSpool, error) {
	dir := filepath.Join(stateDir, "spool")
	return openAuxiliaryStateWithQuarantine("spool", dir, now, logger, func() (*GradedSpool, error) {
		return OpenGradedSpool(dir, maxBytes)
	})
}

func openTimedataResilient(stateDir string, now time.Time, logger *slog.Logger) (*edgecontrol.FileTimedata, error) {
	dir := filepath.Join(stateDir, "timedata")
	return openAuxiliaryStateWithQuarantine("timedata", dir, now, logger, func() (*edgecontrol.FileTimedata, error) {
		return edgecontrol.OpenFileTimedata(dir, edgecontrol.PriorityLow)
	})
}

func openTimedataReplayResilient(
	cfg Config,
	host *edgecontrol.Host,
	timedata *edgecontrol.FileTimedata,
	nextSeq func() uint64,
	nowFn func() time.Time,
	logger *slog.Logger,
) (*TimedataReplayManager, error) {
	cursorPath := filepath.Join(cfg.StateDir, "timedata-resend-cursor.json")
	return openAuxiliaryStateWithQuarantine("timedata_replay_cursor", cursorPath, nowFn(), logger, func() (*TimedataReplayManager, error) {
		return NewTimedataReplayManager(TimedataReplayConfig{
			GatewayID: cfg.GatewayID,
			StateDir:  cfg.StateDir,
			Timedata:  timedata,
			PointMetadata: func(address string) TimedataReplayPointMeta {
				desc, ok := host.ChannelDescriptor(address)
				if !ok {
					return TimedataReplayPointMeta{Priority: edgecontrol.PriorityMedium}
				}
				return TimedataReplayPointMeta{
					DeviceID:  desc.ComponentID,
					PointCode: desc.ChannelID,
					Unit:      desc.Unit,
					Priority:  normalizeTelemetryPriority(desc),
				}
			},
			NextSequence: nextSeq,
			Now:          nowFn,
		})
	})
}

func bootstrapShadowResilient(shadow *ShadowManager, cfg Config, now time.Time, logger *slog.Logger) error {
	shadowPath := filepath.Join(cfg.StateDir, "config-shadow.json")
	_, err := openAuxiliaryStateWithQuarantine("config_shadow", shadowPath, now, logger, func() (struct{}, error) {
		return struct{}{}, shadow.LoadOrBootstrap(cfg)
	})
	return err
}

func openAuxiliaryStateWithQuarantine[T any](
	label string,
	statePath string,
	now time.Time,
	logger *slog.Logger,
	openFn func() (T, error),
) (T, error) {
	val, err := openFn()
	if err == nil {
		return val, nil
	}
	backupPath, qErr := quarantineCorruptPath(statePath, now, maxCorruptStateBackups)
	if qErr != nil || backupPath == "" {
		return val, err
	}
	if logger != nil {
		logger.Error("edge_corrupt_state_quarantined",
			"component", label,
			"path", statePath,
			"backupPath", backupPath,
			"error", err.Error(),
		)
	}
	return openFn()
}

func quarantineCorruptPath(path string, now time.Time, maxBackups int) (string, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return "", errors.New("corrupt path is empty")
	}
	if _, err := os.Stat(trimmed); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", err
	}
	tsMs := max(now.UTC().UnixMilli(), 1)
	prefix := trimmed + ".corrupt-"
	backupPath := prefix + strconv.FormatInt(tsMs, 10)
	for suffix := 1; ; suffix++ {
		if _, err := os.Stat(backupPath); errors.Is(err, os.ErrNotExist) {
			break
		}
		backupPath = prefix + strconv.FormatInt(tsMs, 10) + "-" + strconv.Itoa(suffix)
	}
	if err := os.Rename(trimmed, backupPath); err != nil {
		return "", err
	}
	if maxBackups > 0 {
		dir := filepath.Dir(trimmed)
		basePrefix := filepath.Base(prefix)
		if entries, readErr := os.ReadDir(dir); readErr == nil {
			var matches []string
			for _, entry := range entries {
				if strings.HasPrefix(entry.Name(), basePrefix) {
					matches = append(matches, filepath.Join(dir, entry.Name()))
				}
			}
			sort.Strings(matches)
			if len(matches) > maxBackups {
				for _, stale := range matches[:len(matches)-maxBackups] {
					_ = os.RemoveAll(stale)
				}
			}
		}
	}
	return backupPath, nil
}
