package edgetunnel

import (
	"bytes"
	"context"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func startSSHControlWithRetry(t *testing.T, hub *Hub) (string, net.Listener) {
	t.Helper()
	var lastErr error
	for range 10 {
		probe, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			lastErr = err
			continue
		}
		addr := probe.Addr().String()
		_ = probe.Close()
		ln, err := hub.StartSSHControlLoopbackListener(addr)
		if err == nil {
			return addr, ln
		}
		lastErr = err
	}
	t.Fatalf("StartSSHControlLoopbackListener failed: %v", lastErr)
	return "", nil
}

func TestHubNormalizesCaseAcrossRoutingAndRevocation(t *testing.T) {
	const gwUpper = "0193F000-2000-7000-8000-000000000501"
	const gwLower = "0193f000-2000-7000-8000-000000000501"

	sink := &recordingAuditSink{}
	hub := NewHub(
		WithDefaultGateway(gwUpper),
		WithAuditSink(sink),
		WithAllowedTargetPorts(SSHTargetPort),
		WithPingInterval(time.Minute),
	)
	defer hub.Close()

	sConn, eConn := net.Pipe()
	defer func() { _ = eConn.Close() }()
	sess := hub.registerSession(gwLower, sConn)
	sess.markOpened(context.Background())
	go sess.run(context.Background())

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		_ = RunEdgeConnWithAllowedPorts(ctx, eConn, func(context.Context, uint16) (net.Conn, error) {
			a, b := net.Pipe()
			go func() {
				defer func() { _ = b.Close() }()
				_, _ = io.WriteString(b, "ok")
			}()
			return a, nil
		}, time.Minute, SSHTargetPort)
	}()

	st, err := hub.OpenStream(context.Background(), gwUpper, SSHTargetPort)
	if err != nil {
		t.Fatalf("OpenStream(%s): %v", gwUpper, err)
	}
	got, _ := io.ReadAll(st)
	_ = st.Close()
	if string(got) != "ok" {
		t.Fatalf("got %q, want ok", string(got))
	}

	hub.CloseGateway(gwUpper)
	deadline := time.Now().Add(2 * time.Second)
	for len(hub.ActiveGateways()) != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("CloseGateway(%s) failed to disconnect %v", gwUpper, hub.ActiveGateways())
		}
		runtime.Gosched()
	}
}

type connATestCtxKey struct{}

func TestUpgradeHandlerFailedRecheckPreservesHealthyReplacementSession(t *testing.T) {
	const gwID = "0193f000-2000-7000-8000-000000000502"
	hub := NewHub(
		WithAllowedTargetPorts(SSHTargetPort),
		WithPingInterval(time.Minute),
	)
	defer hub.Close()

	sharedCert := &x509.Certificate{
		Subject:  pkix.Name{CommonName: gwID},
		Raw:      []byte("same-shared-cert-raw-der"),
		NotAfter: time.Now().UTC().Add(time.Hour),
	}

	connAReplaced := make(chan struct{})
	var connACalls atomic.Int32
	handler := NewUpgradeHandler(
		hub,
		func(r *http.Request) (*x509.Certificate, error) {
			return sharedCert, nil
		},
		func(ctx context.Context, _ *x509.Certificate) (string, error) {
			if ctx.Value(connATestCtxKey{}) == true {
				if connACalls.Add(1) == 3 {
					// Wait until Conn B has replaced Conn A in hub.sessions, then fail Conn A's recheck.
					<-connAReplaced
					return "", errors.New("stale context canceled")
				}
			}
			return gwID, nil
		},
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Conn") == "A" {
			r = r.WithContext(context.WithValue(r.Context(), connATestCtxKey{}, true))
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()

	dial := func(tag string) net.Conn {
		c, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		req := "GET /gateway/v1/tunnel HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: " + ProtocolName + "\r\nX-Conn: " + tag + "\r\n\r\n"
		if _, err := io.WriteString(c, req); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 256)
		n, err := c.Read(buf)
		if err != nil || !strings.Contains(string(buf[:n]), "101 Switching Protocols") {
			t.Fatalf("%s upgrade failed: n=%d err=%v %q", tag, n, err, string(buf[:n]))
		}
		return c
	}

	connA := dial("A")
	defer func() { _ = connA.Close() }()
	// Wait until Conn A registered, then dial Conn B which replaces Conn A.
	deadline := time.Now().Add(2 * time.Second)
	for len(hub.ActiveGateways()) != 1 {
		if time.Now().After(deadline) {
			t.Fatal("connA did not register")
		}
		runtime.Gosched()
	}

	connB := dial("B")
	defer func() { _ = connB.Close() }()
	// Conn A socket receives close upon replacement by Conn B.
	var one [1]byte
	_, _ = connA.Read(one[:])
	close(connAReplaced)

	// Allow Conn A handler goroutine to return after failed recheck.
	connBDone := make(chan struct{})
	go func() {
		defer close(connBDone)
		_, _ = io.Copy(io.Discard, connB)
	}()
	runtime.Gosched()
	select {
	case <-connBDone:
		t.Fatal("healthy replacement Conn B was killed by Conn A's failed recheck")
	case <-time.After(40 * time.Millisecond):
	}
	if len(hub.ActiveGateways()) != 1 {
		t.Fatalf("expected Conn B to stay active, got %v", hub.ActiveGateways())
	}
}

func TestCloseWithReasonPreservesPrimaryReasonUnderConcurrency(t *testing.T) {
	const gwID = "0193f000-2000-7000-8000-000000000503"
	for i := range 20 {
		sink := &recordingAuditSink{}
		hub := NewHub(
			WithAuditSink(sink),
			WithPingInterval(time.Minute),
			WithReadTimeout(time.Second),
		)
		sConn, eConn := net.Pipe()
		sess := hub.registerSession(gwID, sConn)
		sess.markOpened(context.Background())

		done := make(chan struct{})
		go func() {
			defer close(done)
			sess.run(context.Background())
		}()

		hub.CloseGateway(gwID)
		_ = eConn.Close()
		<-done
		hub.Close()

		var closeReason string
		for _, ev := range sink.snapshot() {
			if ev.EventType == AuditSessionClosed {
				closeReason = ev.Reason
			}
		}
		if closeReason != "gateway_closed" {
			t.Fatalf("iteration %d: close reason = %q, want gateway_closed", i, closeReason)
		}
	}
}

func TestSessionRejectsAndClosesOnCertificateExpiry(t *testing.T) {
	const gwID = "0193f000-2000-7000-8000-000000000504"
	sink := &recordingAuditSink{}
	hub := NewHub(
		WithAuditSink(sink),
		WithAllowedTargetPorts(SSHTargetPort),
		WithPingInterval(time.Minute),
	)
	defer hub.Close()

	sConn, eConn := net.Pipe()
	defer func() { _ = eConn.Close() }()
	expiredAt := time.Now().UTC().Add(-time.Second)
	sess := hub.registerSessionWithCert(gwID, sConn, "127.0.0.1:443", "abc", expiredAt)
	sess.markOpened(context.Background())

	if _, err := hub.OpenStream(context.Background(), gwID, SSHTargetPort); !errors.Is(err, ErrCertificateExpired) {
		t.Fatalf("expected ErrCertificateExpired, got %v", err)
	}
	var reason string
	for _, ev := range sink.snapshot() {
		if ev.EventType == AuditSessionClosed {
			reason = ev.Reason
		}
	}
	if reason != "certificate_expired" {
		t.Fatalf("close reason = %q, want certificate_expired", reason)
	}
}

func TestSSHControlLoopbackMultiGatewayListingRoutingAndErrors(t *testing.T) {
	const gw1 = "0193f000-2000-7000-8000-000000000601"
	const gw2 = "0193f000-2000-7000-8000-000000000602"

	hub := NewHub(
		WithAllowedTargetPorts(SSHTargetPort),
		WithPingInterval(time.Minute),
		WithOpenTimeout(2*time.Second),
	)
	defer hub.Close()

	if _, err := hub.StartSSHControlLoopbackListener("0.0.0.0:18823"); !errors.Is(err, ErrNonLoopbackAddress) {
		t.Fatalf("expected ErrNonLoopbackAddress, got %v", err)
	}
	ctlAddr, ln := startSSHControlWithRetry(t, hub)
	defer func() { _ = ln.Close() }()

	attachGateway := func(gwID, banner string) {
		sConn, eConn := net.Pipe()
		t.Cleanup(func() {
			_ = sConn.Close()
			_ = eConn.Close()
		})
		sess := hub.registerSession(gwID, sConn)
		sess.markOpened(context.Background())
		go sess.run(context.Background())
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		go func() {
			_ = RunEdgeConnWithAllowedPorts(ctx, eConn, func(_ context.Context, port uint16) (net.Conn, error) {
				if port != SSHTargetPort {
					return nil, ErrPortForbidden
				}
				a, b := net.Pipe()
				go func() {
					defer func() { _ = b.Close() }()
					buf := make([]byte, 32)
					n, _ := b.Read(buf)
					_, _ = io.WriteString(b, banner+":"+string(buf[:n]))
				}()
				return a, nil
			}, time.Minute, SSHTargetPort)
		}()
	}

	attachGateway(gw1, "gw1-ssh")
	attachGateway(gw2, "gw2-ssh")

	sessions, err := ListTunnelSessions(context.Background(), ctlAddr)
	if err != nil {
		t.Fatalf("ListTunnelSessions: %v", err)
	}
	if len(sessions) != 2 || sessions[0].GatewayID != gw1 || sessions[1].GatewayID != gw2 {
		t.Fatalf("unexpected sessions snapshot: %+v", sessions)
	}

	// Ambiguous empty gatewayId must fail cleanly before upgrade (never silent exit 0).
	var out bytes.Buffer
	err = RunGatewaySSHStdioBridge(context.Background(), ctlAddr, "", strings.NewReader("hi"), &out)
	if err == nil || !strings.Contains(err.Error(), ErrAmbiguousGateway.Error()) {
		t.Fatalf("expected ambiguous gateway error, got err=%v out=%q", err, out.String())
	}

	// Invalid UUIDv7 rejected fail-closed.
	if err := RunGatewaySSHStdioBridge(context.Background(), ctlAddr, "not-a-uuid", strings.NewReader("hi"), &out); err == nil {
		t.Fatal("expected invalid gatewayId error")
	}

	// Selecting each gateway routes deterministically (even with uppercase ID).
	var wg sync.WaitGroup
	wg.Add(2)
	for _, tc := range []struct {
		id   string
		want string
	}{
		{strings.ToUpper(gw1), "gw1-ssh:hello1"},
		{gw2, "gw2-ssh:hello2"},
	} {
		go func(id, want string) {
			defer wg.Done()
			var got bytes.Buffer
			payload := "hello1"
			if id == gw2 {
				payload = "hello2"
			}
			if bridgeErr := RunGatewaySSHStdioBridge(context.Background(), ctlAddr, id, strings.NewReader(payload), &got); bridgeErr != nil {
				t.Errorf("bridge %s failed: %v", id, bridgeErr)
				return
			}
			if got.String() != want {
				t.Errorf("bridge %s output = %q, want %q", id, got.String(), want)
			}
		}(tc.id, tc.want)
	}
	wg.Wait()
}
