package edgetunnel

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/quanlaihe/hvac-web/libs/observability"
)

const (
	edgeStreamWriteQueueDepth = 64
	edgeDialTimeout           = 5 * time.Second
)

type edgeStreamWrite struct {
	data []byte
	eof  bool
}

type edgeStream struct {
	id         uint32
	conn       net.Conn
	writeCh    chan edgeStreamWrite
	stopCh     chan struct{}
	closeOnce  sync.Once
	onCleanups func(uint32, *edgeStream)
}

func (es *edgeStream) terminate() {
	es.closeOnce.Do(func() {
		if es.onCleanups != nil {
			es.onCleanups(es.id, es)
		}
		close(es.stopCh)
		_ = es.conn.Close()
	})
}

// enqueue forwards a FrameData/FrameEOF message to the stream writer goroutine
// without blocking the tunnel ReadFrame loop. Returns ok=false only when the
// stream queue is full (backpressure stall), signaling the caller to reset it.
func (es *edgeStream) enqueue(msg edgeStreamWrite) (ok bool) {
	select {
	case <-es.stopCh:
		return true
	default:
	}
	select {
	case es.writeCh <- msg:
		return true
	case <-es.stopCh:
		return true
	default:
		return false
	}
}

func (es *edgeStream) writeLoop(writeTimeout time.Duration, send func(Frame) error) {
	defer observability.Recover(slog.Default(), nil, "connectivity.tunnel_edge_stream_write", func(any) {
		_ = send(Frame{Type: FrameRST, StreamID: es.id})
		es.terminate()
	})
	for {
		select {
		case <-es.stopCh:
			return
		case msg := <-es.writeCh:
			if len(msg.data) > 0 {
				if writeTimeout > 0 {
					_ = es.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
				}
				_, err := es.conn.Write(msg.data)
				if writeTimeout > 0 {
					_ = es.conn.SetWriteDeadline(time.Time{})
				}
				if err != nil {
					_ = send(Frame{Type: FrameRST, StreamID: es.id})
					es.terminate()
					return
				}
			}
			if msg.eof {
				if cw, ok := es.conn.(interface{ CloseWrite() error }); ok {
					_ = cw.CloseWrite()
				} else {
					es.terminate()
					return
				}
			}
		}
	}
}

func (es *edgeStream) readLoop(send func(Frame) error) {
	defer es.terminate()
	defer observability.Recover(slog.Default(), nil, "connectivity.tunnel_edge_stream", func(any) {
		_ = send(Frame{Type: FrameRST, StreamID: es.id})
	})
	buf := make([]byte, 32*1024)
	for {
		n, readErr := es.conn.Read(buf)
		if n > 0 {
			if err := send(Frame{Type: FrameData, StreamID: es.id, Payload: buf[:n]}); err != nil {
				return
			}
		}
		if readErr != nil {
			if errors.Is(readErr, net.ErrClosed) {
				return
			}
			if errors.Is(readErr, io.EOF) {
				_ = send(Frame{Type: FrameEOF, StreamID: es.id})
			} else {
				_ = send(Frame{Type: FrameRST, StreamID: es.id})
			}
			return
		}
	}
}

// RunEdgeConn executes the edge side of the multiplexed tunnel against dialTarget,
// strictly rejecting any port != AllowedTargetPort with OPEN_ERR without dialing.
func RunEdgeConn(ctx context.Context, conn net.Conn, dialTarget func(context.Context, uint16) (net.Conn, error), pingInterval time.Duration) error {
	return runEdgeConn(ctx, conn, dialTarget, pingInterval, defaultWriteTimeout)
}

// RunEdgeConnWithAllowedPorts executes the edge side of the multiplexed tunnel while
// restricting OPEN requests to an explicit subset of IsSupportedTargetPort.
func RunEdgeConnWithAllowedPorts(
	ctx context.Context,
	conn net.Conn,
	dialTarget func(context.Context, uint16) (net.Conn, error),
	pingInterval time.Duration,
	allowedPorts ...uint16,
) error {
	return runEdgeConnWithPorts(ctx, conn, dialTarget, pingInterval, defaultWriteTimeout, buildAllowedPortSet(allowedPorts...))
}

func runEdgeConn(ctx context.Context, conn net.Conn, dialTarget func(context.Context, uint16) (net.Conn, error), pingInterval, writeTimeout time.Duration) error {
	return runEdgeConnWithPorts(ctx, conn, dialTarget, pingInterval, writeTimeout, buildAllowedPortSet(AllowedTargetPort))
}

func runEdgeConnWithPorts(ctx context.Context, conn net.Conn, dialTarget func(context.Context, uint16) (net.Conn, error), pingInterval, writeTimeout time.Duration, allowedPorts map[uint16]struct{}) error {
	var writeMu sync.Mutex
	send := func(frame Frame) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		if writeTimeout > 0 {
			if err := conn.SetWriteDeadline(time.Now().Add(writeTimeout)); err != nil {
				_ = conn.Close()
				return err
			}
		}
		err := WriteFrame(conn, frame)
		if writeTimeout > 0 && err == nil {
			_ = conn.SetWriteDeadline(time.Time{})
		}
		if err != nil {
			_ = conn.Close()
		}
		return err
	}

	var (
		streamsMu     sync.Mutex
		streamsClosed bool
		streams       = make(map[uint32]*edgeStream)
	)
	removeStream := func(id uint32, expected *edgeStream) {
		streamsMu.Lock()
		if current := streams[id]; current == expected {
			delete(streams, id)
		}
		streamsMu.Unlock()
	}
	getStream := func(id uint32) *edgeStream {
		streamsMu.Lock()
		es := streams[id]
		streamsMu.Unlock()
		return es
	}

	done := make(chan struct{})
	defer close(done)
	stopCancel := context.AfterFunc(ctx, func() {
		_ = conn.Close()
	})
	defer stopCancel()

	closeAll := func() {
		streamsMu.Lock()
		streamsClosed = true
		list := make([]*edgeStream, 0, len(streams))
		for id, es := range streams {
			delete(streams, id)
			list = append(list, es)
		}
		streamsMu.Unlock()
		for _, es := range list {
			es.terminate()
		}
		_ = conn.Close()
	}
	defer closeAll()

	if pingInterval > 0 {
		go func() {
			defer observability.Recover(slog.Default(), nil, "connectivity.tunnel_edge_ping", func(any) {
				_ = conn.Close()
			})
			ticker := time.NewTicker(pingInterval)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-ctx.Done():
					_ = conn.Close()
					return
				case <-ticker.C:
					if err := send(Frame{Type: FramePing}); err != nil {
						_ = conn.Close()
						return
					}
				}
			}
		}()
	}

	var readTimeout time.Duration
	if pingInterval > 0 {
		readTimeout = 3 * pingInterval
	}

	for {
		if readTimeout > 0 {
			if err := conn.SetReadDeadline(time.Now().Add(readTimeout)); err != nil {
				return err
			}
		}
		frame, err := ReadFrame(conn)
		if err != nil {
			return err
		}
		switch frame.Type {
		case FrameOpen:
			if len(frame.Payload) != 2 {
				_ = send(Frame{Type: FrameOpenErr, StreamID: frame.StreamID, Payload: []byte("invalid open payload")})
				continue
			}
			port := binary.BigEndian.Uint16(frame.Payload)
			if _, ok := allowedPorts[port]; !ok {
				_ = send(Frame{Type: FrameOpenErr, StreamID: frame.StreamID, Payload: []byte(ErrPortForbidden.Error())})
				continue
			}
			streamID := frame.StreamID
			go func() {
				defer observability.Recover(slog.Default(), nil, "connectivity.tunnel_edge_open", func(any) {
					_ = send(Frame{Type: FrameRST, StreamID: streamID})
				})
				dialCtx, cancel := context.WithTimeout(ctx, edgeDialTimeout)
				targetConn, dialErr := dialTarget(dialCtx, port)
				cancel()
				if dialErr != nil {
					_ = send(Frame{Type: FrameOpenErr, StreamID: streamID, Payload: []byte(dialErr.Error())})
					return
				}
				es := &edgeStream{
					id:         streamID,
					conn:       targetConn,
					writeCh:    make(chan edgeStreamWrite, edgeStreamWriteQueueDepth),
					stopCh:     make(chan struct{}),
					onCleanups: removeStream,
				}
				streamsMu.Lock()
				if streamsClosed {
					streamsMu.Unlock()
					_ = targetConn.Close()
					return
				}
				streams[streamID] = es
				streamsMu.Unlock()

				if err := send(Frame{Type: FrameOpenOK, StreamID: streamID}); err != nil {
					es.terminate()
					return
				}
				go es.writeLoop(writeTimeout, send)
				es.readLoop(send)
			}()
		case FrameData:
			if target := getStream(frame.StreamID); target != nil {
				if !target.enqueue(edgeStreamWrite{data: frame.Payload}) {
					_ = send(Frame{Type: FrameRST, StreamID: frame.StreamID})
					target.terminate()
				}
			}
		case FrameEOF:
			if target := getStream(frame.StreamID); target != nil {
				if !target.enqueue(edgeStreamWrite{eof: true}) {
					_ = send(Frame{Type: FrameRST, StreamID: frame.StreamID})
					target.terminate()
				}
			}
		case FrameRST:
			if target := getStream(frame.StreamID); target != nil {
				target.terminate()
			}
		case FramePing:
			_ = send(Frame{Type: FramePong, Payload: frame.Payload})
		case FramePong:
		}
	}
}
