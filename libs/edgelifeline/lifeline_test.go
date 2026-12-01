package edgelifeline

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type lifelinePKI struct {
	caCert *x509.Certificate
	caKey  *ecdsa.PrivateKey
	caPEM  []byte
	caFile string
}

func newLifelinePKI(t *testing.T, dir, prefix, cn string, now time.Time) *lifelinePKI {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             now.Add(-24 * time.Hour),
		NotAfter:              now.Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	caFile := filepath.Join(dir, prefix+"-ca.crt")
	if err := os.WriteFile(caFile, caPEM, 0o644); err != nil {
		t.Fatal(err)
	}
	return &lifelinePKI{caCert: caCert, caKey: caKey, caPEM: caPEM, caFile: caFile}
}

func (p *lifelinePKI) issuePair(t *testing.T, dir, prefix, cn string, serial int64, notBefore, notAfter time.Time, server bool) (certFile, keyFile string, certPEM []byte, priv *ecdsa.PrivateKey) {
	t.Helper()
	var err error
	priv, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ext := []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	if server {
		ext = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  ext,
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, p.caCert, &priv.PublicKey, p.caKey)
	if err != nil {
		t.Fatal(err)
	}
	certPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	certFile = filepath.Join(dir, prefix+".crt")
	keyFile = filepath.Join(dir, prefix+".key")
	if err := os.WriteFile(certFile, certPEM, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, keyPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	return certFile, keyFile, certPEM, priv
}

func TestWriteFileAtomicConcurrentAndFileLockZeroCorruption(t *testing.T) {
	now := time.Now().UTC()
	dir := t.TempDir()
	pki := newLifelinePKI(t, dir, "atom", "Atom CA", now)
	certFile, _, pem1, _ := pki.issuePair(t, dir, "gw1", "gw-atom", 2, now.Add(-time.Hour), now.Add(time.Hour), false)
	_, _, pem2, _ := pki.issuePair(t, dir, "gw2", "gw-atom", 3, now.Add(-time.Hour), now.Add(2*time.Hour), false)

	var wg sync.WaitGroup
	var readErrors atomic.Int32
	stopReaders := make(chan struct{})
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stopReaders:
					return
				default:
					raw, err := os.ReadFile(certFile)
					if err != nil {
						readErrors.Add(1)
						continue
					}
					if _, err := ParseSinglePEMCert(raw); err != nil {
						readErrors.Add(1)
					}
				}
			}
		}()
	}

	var writeErrors atomic.Int32
	var writerWG sync.WaitGroup
	lockPath := certFile + ".renew.lock"
	for w := range 6 {
		writerWG.Add(1)
		go func(id int) {
			defer writerWG.Done()
			payload := pem1
			if id%2 == 1 {
				payload = pem2
			}
			for range 12 {
				if err := WriteFileAtomic(certFile, payload, 0o644); err != nil {
					writeErrors.Add(1)
				}
				if err := WithFileLock(lockPath, func() error {
					return WriteFileAtomic(certFile, payload, 0o644)
				}); err != nil {
					writeErrors.Add(1)
				}
			}
		}(w)
	}
	writerWG.Wait()
	close(stopReaders)
	wg.Wait()

	if writeErrors.Load() != 0 || readErrors.Load() != 0 {
		t.Fatalf("expected 0 write/read errors under concurrent atomic writes, got writeErr=%d readErr=%d", writeErrors.Load(), readErrors.Load())
	}
}

func TestCheckAndRenewCertificateSplitCAAndClockSkew(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	dir := t.TempDir()
	webCA := newLifelinePKI(t, dir, "web", "Public Web CA", now)
	gwCA := newLifelinePKI(t, dir, "gwca", "Internal Gateway CA", now)
	const gwID = "0193f000-2000-7000-8000-000000000701"

	srvCert, srvKey, _, _ := webCA.issuePair(t, dir, "https", "127.0.0.1", 10, now.Add(-time.Hour), now.Add(48*time.Hour), true)
	srvPair, err := tls.LoadX509KeyPair(srvCert, srvKey)
	if err != nil {
		t.Fatal(err)
	}
	gwCert, gwKey, origPEM, gwPriv := gwCA.issuePair(t, dir, "gateway", gwID, 11, now.Add(-24*time.Hour), now.Add(10*24*time.Hour), false)

	// Next cert NotBefore is 2s ahead of client's clock (testing minor clock lag / second boundary).
	nextTMPL := &x509.Certificate{
		SerialNumber: big.NewInt(12),
		Subject:      pkix.Name{CommonName: gwID},
		NotBefore:    now.Add(2 * time.Second),
		NotAfter:     now.Add(90 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	nextDER, err := x509.CreateCertificate(rand.Reader, nextTMPL, gwCA.caCert, &gwPriv.PublicKey, gwCA.caKey)
	if err != nil {
		t.Fatal(err)
	}
	nextPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: nextDER}))

	var sawRevokeFlag atomic.Bool
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var payload map[string]any
		_ = json.Unmarshal(raw, &payload)
		if v, ok := payload["revokePeerCertificate"].(bool); ok && v {
			sawRevokeFlag.Store(true)
		}
		_ = json.NewEncoder(w).Encode(map[string]string{
			"certificatePem": nextPEM,
			"caPem":          string(gwCA.caPEM),
			"expiresAt":      nextTMPL.NotAfter.Format(time.RFC3339),
		})
	}))
	clientRoots := x509.NewCertPool()
	clientRoots.AddCert(gwCA.caCert)
	srv.TLS = &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{srvPair},
		ClientCAs:    clientRoots,
		ClientAuth:   tls.RequireAndVerifyClientCert,
	}
	srv.StartTLS()
	defer srv.Close()

	// Missing both CAFile and GatewayCAFile must fail closed.
	if _, err := CheckAndRenewCertificate(t.Context(), CertRenewOptions{
		PlatformBaseURL: srv.URL,
		GatewayID:       gwID,
		CertFile:        gwCert,
		KeyFile:         gwKey,
	}); err == nil {
		t.Fatal("expected missing CA paths to fail closed")
	}

	// Unsynced 1970 host clock returns clock_not_synced instead of valid_beyond_threshold.
	unsyncedRes, err := CheckAndRenewCertificate(t.Context(), CertRenewOptions{
		PlatformBaseURL: srv.URL,
		GatewayID:       gwID,
		CertFile:        gwCert,
		KeyFile:         gwKey,
		CAFile:          webCA.caFile,
		GatewayCAFile:   gwCA.caFile,
		ThresholdDays:   14,
		Now:             func() time.Time { return time.Unix(15, 0).UTC() },
	})
	if err != nil || unsyncedRes.Renewed || unsyncedRes.Reason != "clock_not_synced" {
		t.Fatalf("expected clock_not_synced, got res=%+v err=%v", unsyncedRes, err)
	}

	// Split CA renewal succeeds even when leaf NotBefore is 2s ahead of edge clock.
	beforeFP, err := CertFileFingerprintSHA256(gwCert)
	if err != nil || beforeFP == "" {
		t.Fatalf("CertFileFingerprintSHA256: %v", err)
	}
	renewed, err := CheckAndRenewCertificate(t.Context(), CertRenewOptions{
		PlatformBaseURL: srv.URL,
		GatewayID:       strings.ToUpper(gwID),
		CertFile:        gwCert,
		KeyFile:         gwKey,
		CAFile:          webCA.caFile,
		GatewayCAFile:   gwCA.caFile,
		ThresholdDays:   14,
		Now:             func() time.Time { return now },
	})
	if err != nil || !renewed.Renewed || renewed.Reason != "renewed" {
		t.Fatalf("split-CA renewal failed: res=%+v err=%v", renewed, err)
	}
	if sawRevokeFlag.Load() {
		t.Fatal("automated renewal must never set revokePeerCertificate=true before persisting new cert")
	}
	afterDisk, _ := os.ReadFile(gwCert)
	if string(afterDisk) != nextPEM || string(afterDisk) == string(origPEM) {
		t.Fatal("renewed cert not written atomically to disk")
	}
	afterFP, err := CertFileFingerprintSHA256(gwCert)
	if err != nil || afterFP == beforeFP {
		t.Fatalf("expected fingerprint change, before=%s after=%s err=%v", beforeFP, afterFP, err)
	}
}

func TestTunnelClientStalledUpgradeCancelsImmediately(t *testing.T) {
	now := time.Now().UTC()
	dir := t.TempDir()
	pki := newLifelinePKI(t, dir, "up", "Upgrade CA", now)
	srvCert, srvKey, _, _ := pki.issuePair(t, dir, "srv", "127.0.0.1", 2, now.Add(-time.Hour), now.Add(time.Hour), true)
	srvPair, err := tls.LoadX509KeyPair(srvCert, srvKey)
	if err != nil {
		t.Fatal(err)
	}
	gwCert, gwKey, _, _ := pki.issuePair(t, dir, "gw", "0193f000-2000-7000-8000-000000000702", 3, now.Add(-time.Hour), now.Add(time.Hour), false)

	accepted := make(chan struct{}, 1)
	releaseConn := make(chan struct{})
	defer close(releaseConn)

	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{srvPair},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ln.Close() }()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				_ = conn.(*tls.Conn).Handshake()
				select {
				case accepted <- struct{}{}:
				default:
				}
				<-releaseConn
			}(c)
		}
	}()

	var heartbeats atomic.Int32
	client, err := NewTunnelClient(TunnelClientOptions{
		PlatformBaseURL: "https://" + ln.Addr().String(),
		ServerName:      "127.0.0.1",
		CAFile:          pki.caFile,
		CertFile:        gwCert,
		KeyFile:         gwKey,
		OnHeartbeat:     func() { heartbeats.Add(1) },
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		done <- client.Run(ctx)
	}()

	select {
	case <-accepted:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for first stalled TLS handshake")
	}

	// ReloadCredentials must unblock stalled HTTP upgrade immediately and redial.
	client.ReloadCredentials()
	select {
	case <-accepted:
	case <-time.After(1 * time.Second):
		t.Fatal("ReloadCredentials failed to interrupt stalled HTTP upgrade and redial")
	}

	cancel()
	select {
	case <-done:
	case <-time.After(1 * time.Second):
		t.Fatal("TunnelClient.Run remained hung past ctx.Cancel during stalled upgrade")
	}
	if heartbeats.Load() == 0 {
		t.Fatal("expected OnHeartbeat callback to fire")
	}
}

func TestSystemdNotifyWatchdogAndExtend(t *testing.T) {
	if got := WatchdogInterval(30 * time.Second); got != 30*time.Second {
		t.Fatalf("WatchdogInterval fallback = %v, want 30s", got)
	}
	t.Setenv("WATCHDOG_USEC", "45000000")
	if got := WatchdogInterval(30 * time.Second); got != 45*time.Second {
		t.Fatalf("WatchdogInterval parsed = %v, want 45s", got)
	}
	if runtime.GOOS == "windows" {
		t.Skip("unixgram NOTIFY_SOCKET test requires POSIX")
	}

	sockPath := filepath.Join(t.TempDir(), "notify.sock")
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: sockPath, Net: "unixgram"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()

	t.Setenv("NOTIFY_SOCKET", sockPath)
	if err := NotifyReady(); err != nil {
		t.Fatalf("NotifyReady: %v", err)
	}
	if err := NotifyWatchdog(); err != nil {
		t.Fatalf("NotifyWatchdog: %v", err)
	}
	if err := NotifyStartupTimeoutExtend(60 * time.Second); err != nil {
		t.Fatalf("NotifyStartupTimeoutExtend: %v", err)
	}
	buf := make([]byte, 128)
	var got []string
	for range 3 {
		_ = conn.SetReadDeadline(time.Now().Add(time.Second))
		n, err := conn.Read(buf)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, string(buf[:n]))
	}
	if strings.Join(got, ",") != "READY=1,WATCHDOG=1,EXTEND_TIMEOUT_USEC=60000000" {
		t.Fatalf("notify payloads = %v", got)
	}
}
