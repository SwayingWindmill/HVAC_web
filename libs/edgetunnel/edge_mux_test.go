package edgetunnel

import (
	"context"
	"errors"
	"io"
	"net"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type trackingConn struct {
	net.Conn
	mu          sync.Mutex
	blockWrites bool
	writeNotify chan struct{}
	closed      atomic.Bool
	closeCh     chan struct{}
	closeOnce   sync.Once
}

func newTrackingConn(inner net.Conn, blockWrites bool) *trackingConn {
	return &trackingConn{
		Conn:        inner,
		blockWrites: blockWrites,
		writeNotify: make(chan struct{}, 1),
		closeCh:     make(chan struct{}),
	}
}

func (c *trackingConn) Write(p []byte) (int, error) {
	c.mu.Lock()
	block := c.blockWrites
	c.mu.Unlock()
	if block {
		select {
		case c.writeNotify <- struct{}{}:
		default:
		}
		<-c.closeCh
		return 0, net.ErrClosed
	}
	return c.Conn.Write(p)
}

func (c *trackingConn) Close() error {
	c.closed.Store(true)
	c.closeOnce.Do(func() {
		close(c.closeCh)
	})
	return c.Conn.Close()
}

func TestRunEdgeConnReadDeadlineDisconnectsBlackholePeer(t *testing.T) {
	left, right := net.Pipe()
	defer func() { _ = left.Close() }()
	defer func() { _ = right.Close() }()

	// Drain client pings on server side without answering FramePong.
	drainingDone := make(chan struct{})
	go func() {
		defer close(drainingDone)
		for {
			if _, err := ReadFrame(left); err != nil {
				return
			}
		}
	}()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errCh := make(chan error, 1)
	go func() {
		errCh <- RunEdgeConnWithAllowedPorts(
			ctx,
			right,
			func(context.Context, uint16) (net.Conn, error) {
				return nil, errors.New("unused")
			},
			25*time.Millisecond,
			SSHTargetPort,
		)
	}()

	select {
	case err := <-errCh:
		if err == nil {
			t.Fatal("expected blackhole edge tunnel to return timeout error")
		}
	case <-time.After(1 * time.Second):
		t.Fatal("blackhole edge tunnel stayed hung past 3*pingInterval read deadline")
	}
	_ = left.Close()
	<-drainingDone
}

func TestRunEdgeConnCancelCtxClosesWhenPingDisabled(t *testing.T) {
	left, right := net.Pipe()
	defer func() { _ = left.Close() }()

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- RunEdgeConnWithAllowedPorts(
			ctx,
			right,
			func(context.Context, uint16) (net.Conn, error) {
				return nil, errors.New("unused")
			},
			0,
			SSHTargetPort,
		)
	}()

	cancel()
	select {
	case <-errCh:
	case <-time.After(1 * time.Second):
		t.Fatal("RunEdgeConn hung after ctx cancel with pingInterval=0")
	}
}

func TestRunEdgeConnStalledStreamDoesNotDeadlockOtherStreams(t *testing.T) {
	const gwID = "0193f000-2000-7000-8000-000000000401"
	hub := NewHub(
		WithDefaultGateway(gwID),
		WithAllowedTargetPorts(SSHTargetPort),
		WithOpenTimeout(2*time.Second),
		WithPingInterval(time.Minute),
	)
	defer hub.Close()

	var (
		streamNum atomic.Int32
		stalledTC *trackingConn
	)
	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = echoLn.Close() })
	go func() {
		for {
			c, err := echoLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()

	hubConn, edgeConn := net.Pipe()
	sess := hub.registerSession(gwID, hubConn)
	sess.markOpened(context.Background())
	go sess.run(context.Background())

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		_ = runEdgeConnWithPorts(ctx, edgeConn, func(dctx context.Context, port uint16) (net.Conn, error) {
			if port != SSHTargetPort {
				return nil, ErrPortForbidden
			}
			raw, err := (&net.Dialer{Timeout: time.Second}).DialContext(dctx, "tcp", echoLn.Addr().String())
			if err != nil {
				return nil, err
			}
			if streamNum.Add(1) == 1 {
				stalledTC = newTrackingConn(raw, true)
				return stalledTC, nil
			}
			return raw, nil
		}, time.Minute, 200*time.Millisecond, buildAllowedPortSet(SSHTargetPort))
	}()

	s1, err := hub.OpenStream(context.Background(), gwID, SSHTargetPort)
	if err != nil {
		t.Fatalf("OpenStream 1: %v", err)
	}
	defer func() { _ = s1.Close() }()

	// Overflow s1 write queue (depth 64) on stalled target write.
	for range edgeStreamWriteQueueDepth + 8 {
		_, writeErr := s1.Write([]byte("x"))
		if writeErr != nil {
			break
		}
	}
	select {
	case <-stalledTC.writeNotify:
	case <-time.After(1 * time.Second):
		t.Fatal("stalled stream write never reached targetConn")
	}

	// Stream 2 must open and echo cleanly immediately without waiting on s1.
	openCtx, openCancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer openCancel()
	s2, err := hub.OpenStream(openCtx, gwID, SSHTargetPort)
	if err != nil {
		t.Fatalf("OpenStream 2 blocked by stalled stream 1: %v", err)
	}
	defer func() { _ = s2.Close() }()
	if _, err := io.WriteString(s2, "ssh-ok"); err != nil {
		t.Fatal(err)
	}
	_ = s2.CloseWrite()
	got, err := io.ReadAll(s2)
	if err != nil || string(got) != "ssh-ok" {
		t.Fatalf("stream 2 echo = %q err=%v, want ssh-ok", string(got), err)
	}
}

func TestRunEdgeConnClosesTargetFDsAndPingGoroutineOnReset(t *testing.T) {
	const gwID = "0193f000-2000-7000-8000-000000000402"
	hub := NewHub(
		WithDefaultGateway(gwID),
		WithAllowedTargetPorts(SSHTargetPort),
		WithOpenTimeout(2*time.Second),
		WithPingInterval(time.Hour),
	)
	defer hub.Close()

	var (
		tcMu      sync.Mutex
		openedTCs []*trackingConn
	)

	hubConn, edgeConn := net.Pipe()
	sess := hub.registerSession(gwID, hubConn)
	sess.markOpened(context.Background())
	go sess.run(context.Background())

	edgeDone := make(chan error, 1)
	go func() {
		// Parent ctx intentionally never canceled to prove ping goroutine exits cleanly via done channel.
		edgeDone <- RunEdgeConnWithAllowedPorts(context.Background(), edgeConn, func(context.Context, uint16) (net.Conn, error) {
			a, b := net.Pipe()
			go func() {
				_, _ = io.Copy(io.Discard, b)
				_ = b.Close()
			}()
			tc := newTrackingConn(a, false)
			tcMu.Lock()
			openedTCs = append(openedTCs, tc)
			tcMu.Unlock()
			return tc, nil
		}, time.Hour, SSHTargetPort)
	}()

	for range 5 {
		st, err := hub.OpenStream(context.Background(), gwID, SSHTargetPort)
		if err != nil {
			t.Fatalf("OpenStream: %v", err)
		}
		_ = st.Close()
	}

	deadline := time.Now().Add(2 * time.Second)
	for {
		tcMu.Lock()
		allClosed := len(openedTCs) == 5
		for _, tc := range openedTCs {
			if !tc.closed.Load() {
				allClosed = false
				break
			}
		}
		tcMu.Unlock()
		if allClosed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("reset targetConns were leaked instead of closed")
		}
		runtime.Gosched()
	}

	beforeG := runtime.NumGoroutine()
	hub.CloseGateway(gwID)
	select {
	case <-edgeDone:
	case <-time.After(2 * time.Second):
		t.Fatal("RunEdgeConn did not exit after CloseGateway")
	}

	gDeadline := time.Now().Add(2 * time.Second)
	for runtime.NumGoroutine() > beforeG {
		if time.Now().After(gDeadline) {
			t.Fatalf("ping/stream goroutine leaked after tunnel exit: before=%d after=%d", beforeG, runtime.NumGoroutine())
		}
		runtime.Gosched()
	}
}
