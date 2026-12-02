package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgelifeline"
)

const (
	initialCertRetryDelay      = 1 * time.Minute
	maxCertRetryDelay          = 15 * time.Minute
	defaultWatchdogInterval    = 30 * time.Second
	maxOfflineHeartbeatSilence = 90 * time.Second
)

var version = "0.1.0"

func main() {
	if err := runCLI(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "edge-tunnel: %v\n", err)
		os.Exit(1)
	}
}

func runCLI(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("edge-tunnel", flag.ContinueOnError)
	fs.SetOutput(stderr)
	configPath := fs.String("config", defaultTunnelConfigFilePath, "path to edge-tunnel JSON config")
	showVersion := fs.Bool("version", false, "print edge-tunnel version and exit")
	validateConfig := fs.Bool("validate-config", false, "validate config file and exit")
	if err := fs.Parse(args); err != nil {
		return err
	}

	if *showVersion {
		_, err := fmt.Fprintln(stdout, version)
		return err
	}

	cfg, err := LoadConfig(*configPath)
	if err != nil {
		return err
	}
	if *validateConfig {
		_, err := fmt.Fprintln(stdout, "config valid")
		return err
	}

	ctx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	logger := slog.New(slog.NewJSONHandler(stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	return runService(ctx, cfg, logger)
}

func runService(ctx context.Context, cfg Config, logger *slog.Logger) error {
	if logger == nil {
		logger = slog.Default()
	}
	var (
		inSession     atomic.Bool
		lastHeartbeat atomic.Int64
	)
	recordHeartbeat := func() {
		lastHeartbeat.Store(time.Now().UnixNano())
	}
	recordHeartbeat()

	client, err := edgelifeline.NewTunnelClient(edgelifeline.TunnelClientOptions{
		PlatformBaseURL:    cfg.PlatformBaseURL,
		ServerName:         cfg.ServerName,
		CAFile:             cfg.CAFile,
		CertFile:           cfg.CertFile,
		KeyFile:            cfg.KeyFile,
		AllowedTargetPorts: cfg.AllowedTargetPorts,
		PingInterval:       time.Duration(cfg.PingIntervalSec) * time.Second,
		OnConnected: func() {
			inSession.Store(true)
			recordHeartbeat()
			logger.Info("gateway_tunnel_connected", "gateway_id", cfg.GatewayID)
		},
		OnDisconnected: func(err error) {
			inSession.Store(false)
			recordHeartbeat()
			if err != nil && ctx.Err() == nil {
				logger.Warn("gateway_tunnel_session_ended", "gateway_id", cfg.GatewayID, "error", err.Error())
			}
		},
		OnHeartbeat: recordHeartbeat,
		Logger:      logger,
	})
	if err != nil {
		return err
	}

	// Signal READY=1 immediately after stateless config/client validation, before network dial,
	// so offline cold boots never hit systemd TimeoutStartSec.
	_ = edgelifeline.NotifyReady()
	logger.Info("edge_tunnel_started", "version", version, "gateway_id", cfg.GatewayID)

	sighupCh := make(chan os.Signal, 1)
	signal.Notify(sighupCh, syscall.SIGHUP)
	defer signal.Stop(sighupCh)

	var wg sync.WaitGroup
	wg.Add(3)

	go func() {
		defer wg.Done()
		_ = client.Run(ctx)
	}()

	go func() {
		defer wg.Done()
		runCertAndReloadLoop(ctx, cfg, client, sighupCh, logger)
	}()

	go func() {
		defer wg.Done()
		runWatchdogLoop(ctx, &inSession, &lastHeartbeat)
	}()

	<-ctx.Done()
	_ = edgelifeline.NotifyStopping()
	wg.Wait()
	return nil
}

func runWatchdogLoop(ctx context.Context, inSession *atomic.Bool, lastHeartbeat *atomic.Int64) {
	interval := edgelifeline.WatchdogInterval(defaultWatchdogInterval) / 3
	if interval < time.Second {
		interval = time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if inSession.Load() {
				_ = edgelifeline.NotifyWatchdog()
				continue
			}
			lastNano := lastHeartbeat.Load()
			if lastNano > 0 && time.Since(time.Unix(0, lastNano)) <= maxOfflineHeartbeatSilence {
				_ = edgelifeline.NotifyWatchdog()
			}
		}
	}
}

func runCertAndReloadLoop(
	ctx context.Context,
	cfg Config,
	client *edgelifeline.TunnelClient,
	sighupCh <-chan os.Signal,
	logger *slog.Logger,
) {
	lastFP, _ := edgelifeline.CertFileFingerprintSHA256(cfg.CertFile)
	watchTicker := time.NewTicker(time.Duration(cfg.CertWatchIntervalSec) * time.Second)
	defer watchTicker.Stop()

	checkRotationOnDisk := func() {
		fp, err := edgelifeline.CertFileFingerprintSHA256(cfg.CertFile)
		if err != nil || fp == "" {
			return
		}
		if lastFP != "" && fp != lastFP {
			lastFP = fp
			logger.Info("edge_tunnel_cert_rotated_on_disk", "gateway_id", cfg.GatewayID)
			client.ReloadCredentials()
			return
		}
		if lastFP == "" {
			lastFP = fp
		}
	}

	retryDelay := initialCertRetryDelay
	nextRenewDelay := func() time.Duration {
		if !cfg.IsCertRenewEnabled() {
			return time.Duration(cfg.CertRenewCheckIntervalSec) * time.Second
		}
		res, err := edgelifeline.CheckAndRenewCertificate(ctx, edgelifeline.CertRenewOptions{
			PlatformBaseURL: cfg.PlatformBaseURL,
			GatewayID:       cfg.GatewayID,
			ServerName:      cfg.ServerName,
			CAFile:          cfg.CAFile,
			GatewayCAFile:   cfg.GatewayCAFile,
			CertFile:        cfg.CertFile,
			KeyFile:         cfg.KeyFile,
			ThresholdDays:   cfg.CertRenewThresholdDays,
			OnRenewed: func(r edgelifeline.CertRenewResult) {
				if fp, fpErr := edgelifeline.CertFileFingerprintSHA256(cfg.CertFile); fpErr == nil && fp != "" {
					lastFP = fp
				}
				client.ReloadCredentials()
				logger.Info("edge_tunnel_cert_renewed", "gateway_id", cfg.GatewayID, "expires_at", r.ExpiresAt.Format(time.RFC3339))
			},
		})
		if err != nil && ctx.Err() == nil {
			logger.Warn("edge_tunnel_cert_renew_check_failed", "gateway_id", cfg.GatewayID, "error", err.Error())
			wait := retryDelay
			retryDelay = min(retryDelay*2, maxCertRetryDelay)
			return wait
		}
		if res.Reason == "clock_not_synced" {
			logger.Warn("edge_tunnel_cert_clock_not_synced", "gateway_id", cfg.GatewayID)
			wait := retryDelay
			retryDelay = min(retryDelay*2, maxCertRetryDelay)
			return wait
		}
		retryDelay = initialCertRetryDelay
		return time.Duration(cfg.CertRenewCheckIntervalSec) * time.Second
	}

	renewTimer := time.NewTimer(nextRenewDelay())
	defer renewTimer.Stop()

	resetRenewTimer := func(d time.Duration) {
		if !renewTimer.Stop() {
			select {
			case <-renewTimer.C:
			default:
			}
		}
		renewTimer.Reset(d)
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-watchTicker.C:
			checkRotationOnDisk()
		case <-sighupCh:
			logger.Info("edge_tunnel_sighup_reload", "gateway_id", cfg.GatewayID)
			if fp, fpErr := edgelifeline.CertFileFingerprintSHA256(cfg.CertFile); fpErr == nil && fp != "" {
				lastFP = fp
			}
			client.ReloadCredentials()
			resetRenewTimer(nextRenewDelay())
		case <-renewTimer.C:
			resetRenewTimer(nextRenewDelay())
		}
	}
}
