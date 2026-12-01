package edgetunnel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/observability"
	"github.com/quanlaihe/hvac-web/libs/uuidv7"
)

const (
	SSHStdioUpgradeProtocol = "hvac-gateway-ssh-stdio/v1"
	sshControlSessionsPath  = "/internal/tunnel/sessions"
	sshControlSSHPath       = "/internal/tunnel/ssh"
)

// StartSSHControlLoopbackListener binds an internal HTTP control listener on a literal
// loopback address for listing active tunnel sessions and opening gateway-addressed SSH stdio streams.
func (h *Hub) StartSSHControlLoopbackListener(addr string) (net.Listener, error) {
	if err := ValidateLoopbackAddr(addr); err != nil {
		return nil, err
	}
	if !h.isPortAllowed(SSHTargetPort) {
		return nil, fmt.Errorf("%w: port %d not allowed", ErrPortForbidden, SSHTargetPort)
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc(sshControlSessionsPath, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(struct {
			Sessions []SessionSnapshot `json:"sessions"`
		}{
			Sessions: h.ActiveSessions(),
		})
	})
	mux.HandleFunc(sshControlSSHPath, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || !hasUpgradeHeader(r, SSHStdioUpgradeProtocol) {
			http.Error(w, ErrInvalidUpgrade.Error(), http.StatusBadRequest)
			return
		}
		rawGatewayID := strings.TrimSpace(r.URL.Query().Get("gatewayId"))
		gatewayID := normalizeGatewayID(rawGatewayID)
		if rawGatewayID != "" && !uuidv7.IsValid(gatewayID) {
			http.Error(w, "invalid gatewayId", http.StatusBadRequest)
			return
		}
		stream, openErr := h.OpenStream(r.Context(), gatewayID, SSHTargetPort)
		if openErr != nil {
			status := http.StatusServiceUnavailable
			switch {
			case errors.Is(openErr, ErrPortForbidden):
				status = http.StatusForbidden
			case errors.Is(openErr, ErrNoActiveGateway):
				status = http.StatusNotFound
			case errors.Is(openErr, ErrAmbiguousGateway):
				status = http.StatusConflict
			case errors.Is(openErr, ErrCertificateExpired):
				status = http.StatusUnauthorized
			}
			http.Error(w, openErr.Error(), status)
			return
		}
		controller := http.NewResponseController(w)
		conn, brw, hijackErr := controller.Hijack()
		if hijackErr != nil {
			_ = stream.Close()
			http.Error(w, "hijack unsupported", http.StatusInternalServerError)
			return
		}
		defer func() {
			_ = stream.Close()
			_ = conn.Close()
		}()
		if err := conn.SetReadDeadline(time.Time{}); err != nil {
			return
		}
		if err := conn.SetWriteDeadline(time.Time{}); err != nil {
			return
		}
		if _, err := brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: " + SSHStdioUpgradeProtocol + "\r\nConnection: Upgrade\r\n\r\n"); err != nil {
			return
		}
		if err := brw.Flush(); err != nil {
			return
		}
		stdioConn := conn
		if brw.Reader.Buffered() > 0 {
			stdioConn = &bufferedConn{Conn: conn, r: brw.Reader}
		}
		spliceNetConn(stdioConn, stream)
	})

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       30 * time.Second,
	}

	h.mu.Lock()
	if h.closed.Load() {
		h.mu.Unlock()
		_ = ln.Close()
		return nil, net.ErrClosed
	}
	h.listeners = append(h.listeners, ln)
	h.closers = append(h.closers, func() { _ = srv.Close() })
	h.mu.Unlock()

	go func() {
		defer observability.Recover(h.log(), h.metricRegistry(), "connectivity.tunnel_ssh_control_serve")
		_ = srv.Serve(ln)
	}()
	return ln, nil
}

func hasUpgradeHeader(r *http.Request, proto string) bool {
	if r == nil || !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), proto) {
		return false
	}
	for _, part := range strings.Split(r.Header.Get("Connection"), ",") {
		if strings.EqualFold(strings.TrimSpace(part), "upgrade") {
			return true
		}
	}
	return false
}

// RunGatewaySSHStdioBridge connects to the local connectivity SSH control loopback
// listener and bridges stdin/stdout to target port 22 of the selected gateway (or default/sole gateway when empty).
func RunGatewaySSHStdioBridge(ctx context.Context, controlAddr, gatewayID string, in io.Reader, out io.Writer) error {
	if err := ValidateLoopbackAddr(controlAddr); err != nil {
		return err
	}
	trimmedGW := strings.TrimSpace(gatewayID)
	normalizedGW := normalizeGatewayID(trimmedGW)
	if trimmedGW != "" && !uuidv7.IsValid(normalizedGW) {
		return fmt.Errorf("invalid gatewayId %q", gatewayID)
	}

	dialer := &net.Dialer{Timeout: 5 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", strings.TrimSpace(controlAddr))
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()

	stopCancel := context.AfterFunc(ctx, func() {
		_ = conn.Close()
	})
	defer stopCancel()

	if err := conn.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		return err
	}

	reqPath := sshControlSSHPath
	if normalizedGW != "" {
		reqPath += "?gatewayId=" + url.QueryEscape(normalizedGW)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+strings.TrimSpace(controlAddr)+reqPath, nil)
	if err != nil {
		return err
	}
	req.Host = strings.TrimSpace(controlAddr)
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", SSHStdioUpgradeProtocol)
	if err := req.Write(conn); err != nil {
		return err
	}

	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols || !strings.EqualFold(strings.TrimSpace(resp.Header.Get("Upgrade")), SSHStdioUpgradeProtocol) {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		msg := strings.TrimSpace(string(body))
		if msg == "" {
			return fmt.Errorf("ssh control bridge rejected with HTTP %d", resp.StatusCode)
		}
		return fmt.Errorf("ssh control bridge failed (HTTP %d): %s", resp.StatusCode, msg)
	}
	_ = resp.Body.Close()
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return err
	}

	bridgeConn := conn
	if br.Buffered() > 0 {
		bridgeConn = &bufferedConn{Conn: conn, r: br}
	}
	return bridgeNetConnToStdio(ctx, bridgeConn, in, out)
}

// ListTunnelSessions queries active gateway tunnel sessions from the local SSH control loopback listener.
func ListTunnelSessions(ctx context.Context, controlAddr string) ([]SessionSnapshot, error) {
	if err := ValidateLoopbackAddr(controlAddr); err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+strings.TrimSpace(controlAddr)+sshControlSessionsPath, nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("list tunnel sessions failed (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var decoded struct {
		Sessions []SessionSnapshot `json:"sessions"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&decoded); err != nil {
		return nil, err
	}
	return decoded.Sessions, nil
}
