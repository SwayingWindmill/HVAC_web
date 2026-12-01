package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/quanlaihe/hvac-web/libs/edgetunnel"
)

func handleTunnelCLIFlags(tunnelStdio, tunnelGateway, tunnelControlAddr string, tunnelList bool) (handled bool, exitCode int) {
	if strings.TrimSpace(tunnelStdio) != "" && (strings.TrimSpace(tunnelGateway) != "" || tunnelList) {
		_, _ = fmt.Fprintln(os.Stderr, "-tunnel-stdio cannot be combined with -tunnel-gateway or -tunnel-list")
		return true, 1
	}
	if strings.TrimSpace(tunnelStdio) != "" {
		return true, runTunnelStdio(func(ctx context.Context) error {
			return edgetunnel.RunStdioBridge(ctx, tunnelStdio, os.Stdin, os.Stdout)
		})
	}
	if tunnelList {
		listCtx, listCancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
		sessions, err := edgetunnel.ListTunnelSessions(listCtx, tunnelControlAddr)
		listCancel()
		if err != nil {
			_, _ = fmt.Fprintln(os.Stderr, err.Error())
			return true, 1
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(sessions); err != nil {
			_, _ = fmt.Fprintln(os.Stderr, err.Error())
			return true, 1
		}
		return true, 0
	}
	if strings.TrimSpace(tunnelGateway) != "" {
		return true, runTunnelStdio(func(ctx context.Context) error {
			return edgetunnel.RunGatewaySSHStdioBridge(ctx, tunnelControlAddr, tunnelGateway, os.Stdin, os.Stdout)
		})
	}
	return false, 0
}

func runTunnelStdio(fn func(context.Context) error) int {
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	err := fn(ctx)
	cancel()
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, err.Error())
		return 1
	}
	return 0
}
