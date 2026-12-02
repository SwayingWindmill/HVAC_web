package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgelifeline"
	"github.com/quanlaihe/hvac-web/libs/edgetunnel"
)

type syncSafeBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncSafeBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncSafeBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

func TestParseConfigDefaultsAndValidation(t *testing.T) {
	raw := []byte(`{
		"gatewayId": "0193F000-2000-7000-8000-000000000801",
		"platformBaseUrl": "https://hvac.example.com",
		"gatewayCaFile": "/root/hvac-platform/broker-ca.crt",
		"certFile": "/root/hvac-platform/gateway.crt",
		"keyFile": "/root/hvac-platform/gateway.key"
	}`)
	cfg, err := ParseConfig(raw)
	if err != nil {
		t.Fatalf("ParseConfig failed: %v", err)
	}
	if cfg.GatewayID != "0193f000-2000-7000-8000-000000000801" {
		t.Fatalf("GatewayID = %q, want lowercase UUIDv7", cfg.GatewayID)
	}
	if !slices.Equal(cfg.AllowedTargetPorts, []uint16{22}) || cfg.PingIntervalSec != 25 || cfg.CertWatchIntervalSec != 60 {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}

	// Reject unknown fields cleanly.
	if _, err := ParseConfig([]byte(`{"gatewayId":"0193f000-2000-7000-8000-000000000801","platformBaseUrl":"https://hvac.example.com","gatewayCaFile":"/tmp/ca.crt","certFile":"/tmp/a.crt","keyFile":"/tmp/a.key","extraField":1}`)); err == nil {
		t.Fatal("expected unknown field error")
	}
	// Reject pingIntervalSec >= 111 (too close to nginx 120s timeout).
	if _, err := ParseConfig([]byte(`{"gatewayId":"0193f000-2000-7000-8000-000000000801","platformBaseUrl":"https://hvac.example.com","gatewayCaFile":"/tmp/ca.crt","certFile":"/tmp/a.crt","keyFile":"/tmp/a.key","pingIntervalSec":115}`)); err == nil {
		t.Fatal("expected pingIntervalSec=115 to be rejected")
	}
	// Reject unsupported target port 80.
	if _, err := ParseConfig([]byte(`{"gatewayId":"0193f000-2000-7000-8000-000000000801","platformBaseUrl":"https://hvac.example.com","gatewayCaFile":"/tmp/ca.crt","certFile":"/tmp/a.crt","keyFile":"/tmp/a.key","allowedTargetPorts":[80]}`)); err == nil {
		t.Fatal("expected port 80 to be rejected")
	}
	// Reject missing gatewayCaFile/caFile when certRenewEnabled is true.
	if _, err := ParseConfig([]byte(`{"gatewayId":"0193f000-2000-7000-8000-000000000801","platformBaseUrl":"https://hvac.example.com","certFile":"/tmp/a.crt","keyFile":"/tmp/a.key"}`)); err == nil {
		t.Fatal("expected missing CA when certRenewEnabled=true to fail")
	}
	// Allow omitted caFile/gatewayCaFile when certRenewEnabled is explicitly false.
	if _, err := ParseConfig([]byte(`{"gatewayId":"0193f000-2000-7000-8000-000000000801","platformBaseUrl":"https://hvac.example.com","certFile":"/tmp/a.crt","keyFile":"/tmp/a.key","certRenewEnabled":false}`)); err != nil {
		t.Fatalf("expected certRenewEnabled=false without caFile to succeed, got %v", err)
	}
}

func TestEdgeTunnelDependencyPurity(t *testing.T) {
	cmd := exec.Command("go", "list", "-deps", "-f", "{{if not .Standard}}{{.ImportPath}}{{end}}", ".")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go list -deps failed: %v\n%s", err, string(out))
	}

	allowed := map[string]struct{}{
		"github.com/quanlaihe/hvac-web/cmd/edge-tunnel":    {},
		"github.com/quanlaihe/hvac-web/libs/edgetunnel":    {},
		"github.com/quanlaihe/hvac-web/libs/edgepop":       {},
		"github.com/quanlaihe/hvac-web/libs/edgelifeline":  {},
		"github.com/quanlaihe/hvac-web/libs/uuidv7":        {},
		"github.com/quanlaihe/hvac-web/libs/observability": {},
	}
	for _, rawLine := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		pkg := strings.TrimSpace(rawLine)
		if pkg == "" {
			continue
		}
		if _, ok := allowed[pkg]; !ok {
			t.Fatalf("cmd/edge-tunnel dependency purity violated: unexpected package %q (must stay decoupled from edgecontrol/mqttclient/modules/services/external drivers)", pkg)
		}
	}
}

func TestSystemdUnitProtectsEdgeTunnelLifeline(t *testing.T) {
	unitPath := filepath.Join("..", "..", "deploy", "edge-tunnel", "hvac-edge-tunnel.service")
	raw, err := os.ReadFile(unitPath)
	if err != nil {
		t.Fatalf("read %s: %v", unitPath, err)
	}
	kv := make(map[string]string)
	for _, line := range strings.Split(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "[") {
			continue
		}
		key, val, ok := strings.Cut(trimmed, "=")
		if ok {
			kv[strings.TrimSpace(key)] = strings.TrimSpace(val)
		}
	}
	if kv["Type"] != "notify" {
		t.Fatalf("Type = %q, want notify", kv["Type"])
	}
	if kv["StartLimitIntervalSec"] != "0" {
		t.Fatalf("StartLimitIntervalSec = %q, want 0", kv["StartLimitIntervalSec"])
	}
	if kv["Restart"] != "always" {
		t.Fatalf("Restart = %q, want always", kv["Restart"])
	}
	parsePositiveInt := func(k string) int {
		v, err := strconv.Atoi(kv[k])
		if err != nil {
			t.Fatalf("%s=%q not integer: %v", k, kv[k], err)
		}
		return v
	}
	if got := parsePositiveInt("TimeoutStartSec"); got < 30 {
		t.Fatalf("TimeoutStartSec = %d, want >= 30", got)
	}
	if got := parsePositiveInt("TimeoutStopSec"); got < 15 {
		t.Fatalf("TimeoutStopSec = %d, want >= 15", got)
	}
	if got := parsePositiveInt("WatchdogSec"); got < 30 {
		t.Fatalf("WatchdogSec = %d, want >= 30", got)
	}
	if oom, err := strconv.Atoi(kv["OOMScoreAdjust"]); err != nil || oom > -800 {
		t.Fatalf("OOMScoreAdjust = %q, want <= -800", kv["OOMScoreAdjust"])
	}
	execStart := kv["ExecStart"]
	if !strings.HasPrefix(execStart, "/opt/hvac-edge-tunnel/hvac-edge-tunnel ") || strings.Contains(execStart, "/ota/") {
		t.Fatalf("ExecStart = %q, must be dedicated /opt/hvac-edge-tunnel binary outside edge-gateway OTA", execStart)
	}
}

func TestRunCLIVersionAndValidateConfig(t *testing.T) {
	var out, errOut bytes.Buffer
	if err := runCLI([]string{"--version"}, &out, &errOut); err != nil {
		t.Fatalf("--version failed: %v", err)
	}
	if strings.TrimSpace(out.String()) == "" {
		t.Fatal("expected non-empty --version output")
	}

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(cfgPath, []byte(`{
		"gatewayId": "0193f000-2000-7000-8000-000000000802",
		"platformBaseUrl": "https://hvac.example.com",
		"gatewayCaFile": "/root/hvac-platform/broker-ca.crt",
		"certFile": "/root/hvac-platform/gateway.crt",
		"keyFile": "/root/hvac-platform/gateway.key"
	}`), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := runCLI([]string{"--validate-config", "--config", cfgPath}, &out, &errOut); err != nil {
		t.Fatalf("--validate-config failed: %v", err)
	}
	if !strings.Contains(out.String(), "config valid") {
		t.Fatalf("unexpected --validate-config output: %q", out.String())
	}
}

func issueTestCertPair(t *testing.T, dir, prefix, cn string, serial int64, caCert *x509.Certificate, caKey *ecdsa.PrivateKey, server bool) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	ext := []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	ku := x509.KeyUsageDigitalSignature
	if caCert == nil {
		ku = x509.KeyUsageCertSign | x509.KeyUsageCRLSign
		ext = nil
	} else if server {
		ext = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(serial),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(60 * 24 * time.Hour),
		KeyUsage:              ku,
		ExtKeyUsage:           ext,
		BasicConstraintsValid: caCert == nil,
		IsCA:                  caCert == nil,
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1")},
	}
	parent := tmpl
	signer := key
	if caCert != nil {
		parent = caCert
		signer = caKey
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, parent, &key.PublicKey, signer)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certPath := filepath.Join(dir, prefix+".crt")
	keyPath := filepath.Join(dir, prefix+".key")
	if err := os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	return certPath, keyPath
}

func TestRunServiceEndToEndTunnelAndShutdown(t *testing.T) {
	dir := t.TempDir()
	caCertPath, caKeyPath := issueTestCertPair(t, dir, "ca", "Lifeline Test CA", 1, nil, nil, false)
	caPEM, _ := os.ReadFile(caCertPath)
	caBlock, _ := pem.Decode(caPEM)
	caCert, _ := x509.ParseCertificate(caBlock.Bytes)
	keyPEM, _ := os.ReadFile(caKeyPath)
	keyBlock, _ := pem.Decode(keyPEM)
	caKeyAny, _ := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	caKey := caKeyAny.(*ecdsa.PrivateKey)

	const gwID = "0193f000-2000-7000-8000-000000000803"
	srvCertPath, srvKeyPath := issueTestCertPair(t, dir, "srv", "127.0.0.1", 2, caCert, caKey, true)
	srvPair, err := tls.LoadX509KeyPair(srvCertPath, srvKeyPath)
	if err != nil {
		t.Fatal(err)
	}
	gwCertPath, gwKeyPath := issueTestCertPair(t, dir, "gw", gwID, 3, caCert, caKey, false)

	hub := edgetunnel.NewHub(
		edgetunnel.WithAllowedTargetPorts(edgetunnel.SSHTargetPort),
		edgetunnel.WithPingInterval(time.Minute),
		edgetunnel.WithOpenTimeout(2*time.Second),
	)
	defer hub.Close()

	mux := http.NewServeMux()
	mux.Handle("GET /gateway/v1/tunnel", edgetunnel.NewUpgradeHandler(
		hub,
		func(r *http.Request) (*x509.Certificate, error) {
			if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
				return nil, errors.New("missing cert")
			}
			return r.TLS.PeerCertificates[0], nil
		},
		func(_ context.Context, peer *x509.Certificate) (string, error) {
			return peer.Subject.CommonName, nil
		},
	))

	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	srv := httptest.NewUnstartedServer(mux)
	srv.TLS = &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{srvPair},
		ClientCAs:    pool,
		ClientAuth:   tls.RequireAndVerifyClientCert,
		NextProtos:   []string{"http/1.1"},
	}
	srv.StartTLS()
	defer srv.Close()

	var logBuf syncSafeBuffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	disabled := false
	cfg := Config{
		GatewayID:                 gwID,
		PlatformBaseURL:           srv.URL,
		ServerName:                "127.0.0.1",
		CAFile:                    caCertPath,
		GatewayCAFile:             caCertPath,
		CertFile:                  gwCertPath,
		KeyFile:                   gwKeyPath,
		AllowedTargetPorts:        []uint16{edgetunnel.SSHTargetPort},
		PingIntervalSec:           25,
		CertRenewEnabled:          &disabled,
		CertRenewCheckIntervalSec: 43200,
		CertRenewThresholdDays:    14,
		CertWatchIntervalSec:      5,
	}

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		done <- runService(ctx, cfg, logger)
	}()

	deadline := time.Now().Add(5 * time.Second)
	for len(hub.ActiveGateways()) == 0 || !strings.Contains(logBuf.String(), "gateway_tunnel_connected") {
		if time.Now().After(deadline) {
			t.Fatalf("edge-tunnel did not connect & log gateway_tunnel_connected in time: gateways=%v logs=%q", hub.ActiveGateways(), logBuf.String())
		}
		runtime.Gosched()
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("runService returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("runService did not shut down cleanly")
	}
}

func TestRunCertAndReloadLoopDetectsDiskRotationAndSIGHUP(t *testing.T) {
	dir := t.TempDir()
	caCertPath, caKeyPath := issueTestCertPair(t, dir, "ca", "Rotate CA", 1, nil, nil, false)
	caPEM, _ := os.ReadFile(caCertPath)
	caBlock, _ := pem.Decode(caPEM)
	caCert, _ := x509.ParseCertificate(caBlock.Bytes)
	keyPEM, _ := os.ReadFile(caKeyPath)
	keyBlock, _ := pem.Decode(keyPEM)
	caKeyAny, _ := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	caKey := caKeyAny.(*ecdsa.PrivateKey)

	const gwID = "0193f000-2000-7000-8000-000000000804"
	srvCertPath, srvKeyPath := issueTestCertPair(t, dir, "srv", "127.0.0.1", 2, caCert, caKey, true)
	srvPair, err := tls.LoadX509KeyPair(srvCertPath, srvKeyPath)
	if err != nil {
		t.Fatal(err)
	}
	gwCertPath, gwKeyPath := issueTestCertPair(t, dir, "gw", gwID, 3, caCert, caKey, false)

	hub := edgetunnel.NewHub(
		edgetunnel.WithAllowedTargetPorts(edgetunnel.SSHTargetPort),
		edgetunnel.WithPingInterval(time.Minute),
	)
	defer hub.Close()

	mux := http.NewServeMux()
	mux.Handle("GET /gateway/v1/tunnel", edgetunnel.NewUpgradeHandler(
		hub,
		func(r *http.Request) (*x509.Certificate, error) {
			return r.TLS.PeerCertificates[0], nil
		},
		func(_ context.Context, peer *x509.Certificate) (string, error) {
			return peer.Subject.CommonName, nil
		},
	))
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	srv := httptest.NewUnstartedServer(mux)
	srv.TLS = &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{srvPair},
		ClientCAs:    pool,
		ClientAuth:   tls.RequireAndVerifyClientCert,
		NextProtos:   []string{"http/1.1"},
	}
	srv.StartTLS()
	defer srv.Close()

	connectedCh := make(chan struct{}, 8)
	var logBuf syncSafeBuffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	disabled := false
	cfg := Config{
		GatewayID:                 gwID,
		PlatformBaseURL:           srv.URL,
		ServerName:                "127.0.0.1",
		CAFile:                    caCertPath,
		GatewayCAFile:             caCertPath,
		CertFile:                  gwCertPath,
		KeyFile:                   gwKeyPath,
		AllowedTargetPorts:        []uint16{edgetunnel.SSHTargetPort},
		PingIntervalSec:           25,
		CertRenewEnabled:          &disabled,
		CertRenewCheckIntervalSec: 43200,
		CertRenewThresholdDays:    14,
		CertWatchIntervalSec:      5,
	}

	client, err := edgelifeline.NewTunnelClient(edgelifeline.TunnelClientOptions{
		PlatformBaseURL:    cfg.PlatformBaseURL,
		ServerName:         cfg.ServerName,
		CAFile:             cfg.CAFile,
		CertFile:           cfg.CertFile,
		KeyFile:            cfg.KeyFile,
		AllowedTargetPorts: cfg.AllowedTargetPorts,
		PingInterval:       time.Minute,
		OnConnected:        func() { connectedCh <- struct{}{} },
		Logger:             logger,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() { _ = client.Run(ctx) }()
	select {
	case <-connectedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("initial connect failed")
	}

	sighupCh := make(chan os.Signal, 1)
	loopDone := make(chan struct{})
	go func() {
		defer close(loopDone)
		runCertAndReloadLoop(ctx, cfg, client, sighupCh, logger)
	}()

	// Rotate disk cert files and signal SIGHUP -> client must reconnect immediately with new cert.
	nextCertPath, nextKeyPath := issueTestCertPair(t, dir, "gw-next", gwID, 99, caCert, caKey, false)
	nextCertPEM, _ := os.ReadFile(nextCertPath)
	nextKeyPEM, _ := os.ReadFile(nextKeyPath)
	if err := edgelifeline.WriteFileAtomic(gwKeyPath, nextKeyPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := edgelifeline.WriteFileAtomic(gwCertPath, nextCertPEM, 0o644); err != nil {
		t.Fatal(err)
	}
	sighupCh <- os.Interrupt
	select {
	case <-connectedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for SIGHUP credential reload")
	}
	if !strings.Contains(logBuf.String(), "edge_tunnel_sighup_reload") {
		t.Fatalf("expected SIGHUP reload log, got %q", logBuf.String())
	}
	cancel()
	<-loopDone
}

func TestCutoverScriptSupportsSyslogFallback(t *testing.T) {
	scriptPath, err := filepath.Abs(filepath.Join("..", "..", "deploy", "edge-tunnel", "cutover-from-edge-gateway.sh"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(scriptPath)
	if err != nil {
		t.Fatalf("read cutover script: %v", err)
	}
	src := string(raw)
	for _, needle := range []string{"SYSLOG_FILE", "SYSLOG_INODE", "SYSLOG_OFFSET", "tunnel_connected_since_cutover", "last-cutover.log", `"gateway_tunnel_connected"`} {
		if !strings.Contains(src, needle) {
			t.Fatalf("cutover script missing expected syslog fallback token %q", needle)
		}
	}
	if runtime.GOOS == "windows" {
		return
	}
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("bash not found in PATH")
	}

	dir := t.TempDir()
	tunnelDir := filepath.Join(dir, "tunnel")
	gwDir := filepath.Join(dir, "gateway")
	stubBin := filepath.Join(dir, "bin")
	for _, d := range []string{tunnelDir, filepath.Join(gwDir, "ota"), stubBin} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	syslogPath := filepath.Join(dir, "syslog")
	if err := os.WriteFile(syslogPath, []byte("Dec  1 00:00:00 IOTRouter hvac-edge-tunnel[1]: {\"msg\":\"gateway_tunnel_connected\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	fakeOK := "#!/usr/bin/env bash\nexit 0\n"
	for _, binPath := range []string{filepath.Join(tunnelDir, "hvac-edge-tunnel"), filepath.Join(gwDir, "ota", "current")} {
		if err := os.WriteFile(binPath, []byte(fakeOK), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(tunnelDir, "config.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(gwDir, "config.json"), []byte(`{"tunnel":{"enabled":true},"certRenewEnabled":true}`), 0o600); err != nil {
		t.Fatal(err)
	}

	// Simulate systemd-journald Storage=none (journalctl returns no entries) plus rsyslog writing after SYSLOG_OFFSET.
	if err := os.WriteFile(filepath.Join(stubBin, "journalctl"), []byte("#!/usr/bin/env bash\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	systemctlStub := `#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "enable" && "${2:-}" == "--now" && "${3:-}" == "hvac-edge-tunnel.service" ]]; then
  printf 'Dec  1 21:45:36 IOTRouter hvac-edge-tunnel[42]: {"level":"INFO","msg":"gateway_tunnel_connected"}\n' >> "${SYSLOG_FILE}"
fi
exit 0
`
	if err := os.WriteFile(filepath.Join(stubBin, "systemctl"), []byte(systemctlStub), 0o755); err != nil {
		t.Fatal(err)
	}

	syntaxCmd := exec.Command("bash", "-n", scriptPath)
	if out, err := syntaxCmd.CombinedOutput(); err != nil {
		t.Fatalf("bash -n failed: %v\n%s", err, out)
	}

	runCmd := exec.Command("bash", scriptPath)
	runCmd.Env = append(os.Environ(),
		"PATH="+stubBin+":"+os.Getenv("PATH"),
		"TUNNEL_DIR="+tunnelDir,
		"GATEWAY_DIR="+gwDir,
		"SYSLOG_FILE="+syslogPath,
		"DEADMAN_TIMEOUT_SEC=5",
	)
	if out, err := runCmd.CombinedOutput(); err != nil {
		t.Fatalf("cutover script failed under Storage=none syslog fallback: %v\n%s", err, out)
	}
	cutoverLog, err := os.ReadFile(filepath.Join(tunnelDir, "last-cutover.log"))
	if err != nil || !strings.Contains(string(cutoverLog), "cutover succeeded") {
		t.Fatalf("expected last-cutover.log success marker, err=%v log=%q", err, cutoverLog)
	}
	gwCfg, err := os.ReadFile(filepath.Join(gwDir, "config.json"))
	if err != nil || !strings.Contains(string(gwCfg), `"enabled": false`) || !strings.Contains(string(gwCfg), `"certRenewEnabled": false`) {
		t.Fatalf("expected gateway config disabled flags, err=%v cfg=%s", err, gwCfg)
	}
}
