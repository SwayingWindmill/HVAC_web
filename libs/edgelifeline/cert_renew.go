package edgelifeline

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	maxRenewResponseBytes         = 512 << 10
	defaultCertRenewThresholdDays = 14
	maxRenewNotBeforeClockSkew    = 5 * time.Minute
)

// CertRenewOptions configures split-CA, flock-serialized 14-day mTLS certificate renewal.
type CertRenewOptions struct {
	PlatformBaseURL string
	GatewayID       string
	ServerName      string
	CertFile        string
	KeyFile         string
	CAFile          string // HTTPS server root CA bundle; empty uses OS trust store.
	GatewayCAFile   string // Pinned internal Gateway CA for verifying /gateway/v1/renew caPem & leaf cert; falls back to CAFile.
	ThresholdDays   int
	Now             func() time.Time
	OnRenewed       func(CertRenewResult)
}

// CertRenewResult describes the outcome of a certificate expiration check/renewal pass.
type CertRenewResult struct {
	Renewed   bool
	Reason    string
	GatewayID string
	ExpiresAt time.Time
}

// CheckAndRenewCertificate inspects CertFile under an advisory file lock and renews it against
// /gateway/v1/renew if within ThresholdDays. It distinguishes CAFile (HTTPS TLS verification)
// from GatewayCAFile (pinned internal Gateway CA verification) and detects unsynced host clocks.
func CheckAndRenewCertificate(ctx context.Context, opts CertRenewOptions) (CertRenewResult, error) {
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	pinnedCAPath := strings.TrimSpace(opts.GatewayCAFile)
	if pinnedCAPath == "" {
		pinnedCAPath = strings.TrimSpace(opts.CAFile)
	}
	if pinnedCAPath == "" {
		return CertRenewResult{}, errors.New("gatewayCaFile or caFile is required to verify renewed gateway CA")
	}

	var result CertRenewResult
	lockPath := strings.TrimSpace(opts.CertFile) + ".renew.lock"
	err := WithFileLock(lockPath, func() error {
		var innerErr error
		result, innerErr = checkAndRenewUnderLock(ctx, opts, pinnedCAPath, nowFn)
		return innerErr
	})
	if err != nil {
		return CertRenewResult{}, err
	}
	if result.Renewed && opts.OnRenewed != nil {
		opts.OnRenewed(result)
	}
	return result, nil
}

func checkAndRenewUnderLock(ctx context.Context, opts CertRenewOptions, pinnedCAPath string, nowFn func() time.Time) (CertRenewResult, error) {
	now := nowFn().UTC()
	thresholdDays := opts.ThresholdDays
	if thresholdDays <= 0 {
		thresholdDays = defaultCertRenewThresholdDays
	}

	certPEM, err := os.ReadFile(strings.TrimSpace(opts.CertFile))
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("read gateway cert %s: %w", opts.CertFile, err)
	}
	leaf, err := ParseSinglePEMCert(certPEM)
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("parse gateway cert: %w", err)
	}
	gatewayID := strings.TrimSpace(leaf.Subject.CommonName)
	if want := strings.TrimSpace(opts.GatewayID); want != "" && !strings.EqualFold(gatewayID, want) {
		return CertRenewResult{}, fmt.Errorf("gateway cert CN %q does not match configured gatewayId %q", gatewayID, want)
	}

	if now.Before(leaf.NotBefore) {
		return CertRenewResult{
			Renewed:   false,
			Reason:    "clock_not_synced",
			GatewayID: gatewayID,
			ExpiresAt: leaf.NotAfter,
		}, nil
	}

	remaining := leaf.NotAfter.Sub(now)
	if remaining > time.Duration(thresholdDays)*24*time.Hour {
		return CertRenewResult{
			Renewed:   false,
			Reason:    "valid_beyond_threshold",
			GatewayID: gatewayID,
			ExpiresAt: leaf.NotAfter,
		}, nil
	}

	pinnedCAPEM, err := os.ReadFile(pinnedCAPath)
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("read pinned gateway CA %s: %w", pinnedCAPath, err)
	}
	currentCA, err := ParseSinglePEMCert(pinnedCAPEM)
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("parse pinned gateway CA cert: %w", err)
	}
	pinnedRoots := x509.NewCertPool()
	if !pinnedRoots.AppendCertsFromPEM(pinnedCAPEM) {
		return CertRenewResult{}, fmt.Errorf("invalid pinned gateway CA PEM in %s", pinnedCAPath)
	}

	client, id, err := NewMTLSHTTPClient(opts.CAFile, opts.CertFile, opts.KeyFile, opts.ServerName, 20*time.Second)
	if err != nil {
		return CertRenewResult{}, err
	}
	csrPEM, expectedPubDER, err := createPKCS10CSRPEM(gatewayID, id.Signer)
	if err != nil {
		return CertRenewResult{}, err
	}

	// Never request revokePeerCertificate=true here; the old cert must stay valid until
	// the renewed leaf certificate is durably written to disk.
	body, err := json.Marshal(map[string]any{"csrPem": string(csrPEM)})
	if err != nil {
		return CertRenewResult{}, err
	}
	renewURL := strings.TrimRight(strings.TrimSpace(opts.PlatformBaseURL), "/") + "/gateway/v1/renew"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, renewURL, bytes.NewReader(body))
	if err != nil {
		return CertRenewResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if err := SignHTTPPoPIfPresent(req, id, now); err != nil {
		return CertRenewResult{}, fmt.Errorf("sign renew PoP: %w", err)
	}

	resp, err := client.Do(req)
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("request gateway certificate renew: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxRenewResponseBytes))
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("read renew response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return CertRenewResult{}, fmt.Errorf("gateway certificate renew failed with HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		CertificatePEM string `json:"certificatePem"`
		CAPEM          string `json:"caPem"`
		ExpiresAt      string `json:"expiresAt"`
	}
	if err := json.Unmarshal(respBytes, &parsed); err != nil {
		return CertRenewResult{}, fmt.Errorf("decode renew response: %w", err)
	}
	if strings.TrimSpace(parsed.CertificatePEM) == "" || strings.TrimSpace(parsed.CAPEM) == "" {
		return CertRenewResult{}, errors.New("renew response missing certificatePem or caPem")
	}

	responseCA, err := ParseSinglePEMCert([]byte(parsed.CAPEM))
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("parse response CA cert: %w", err)
	}
	if !bytes.Equal(currentCA.Raw, responseCA.Raw) {
		return CertRenewResult{}, errors.New("renew response CA certificate does not match pinned CA")
	}

	nextCert, err := ParseSinglePEMCert([]byte(parsed.CertificatePEM))
	if err != nil {
		return CertRenewResult{}, fmt.Errorf("parse renewed leaf certificate: %w", err)
	}
	verifyNow := nowFn().UTC()
	if verifyNow.Before(nextCert.NotBefore) && nextCert.NotBefore.Sub(verifyNow) <= maxRenewNotBeforeClockSkew {
		verifyNow = nextCert.NotBefore
	}
	if _, err := nextCert.Verify(x509.VerifyOptions{
		Roots:       pinnedRoots,
		CurrentTime: verifyNow,
		KeyUsages:   []x509.ExtKeyUsage{x509.ExtKeyUsageAny},
	}); err != nil {
		return CertRenewResult{}, fmt.Errorf("renewed certificate failed pinned CA verification: %w", err)
	}
	gotPubDER, err := x509.MarshalPKIXPublicKey(nextCert.PublicKey)
	if err != nil || !bytes.Equal(expectedPubDER, gotPubDER) {
		return CertRenewResult{}, errors.New("renewed certificate public key does not match gateway private key")
	}
	if !strings.EqualFold(strings.TrimSpace(nextCert.Subject.CommonName), gatewayID) {
		return CertRenewResult{}, errors.New("renewed certificate CN does not match gateway identity")
	}

	if err := WriteFileAtomic(opts.CertFile, []byte(parsed.CertificatePEM), 0o644); err != nil {
		return CertRenewResult{}, fmt.Errorf("write renewed certificate atomically: %w", err)
	}
	return CertRenewResult{
		Renewed:   true,
		Reason:    "renewed",
		GatewayID: gatewayID,
		ExpiresAt: nextCert.NotAfter,
	}, nil
}

func createPKCS10CSRPEM(commonName string, signer crypto.Signer) ([]byte, []byte, error) {
	pubDER, err := x509.MarshalPKIXPublicKey(signer.Public())
	if err != nil {
		return nil, nil, err
	}
	csrDER, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{
		Subject: pkix.Name{CommonName: commonName},
	}, signer)
	if err != nil {
		return nil, nil, fmt.Errorf("create PKCS#10 CSR: %w", err)
	}
	csrPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: csrDER})
	return csrPEM, pubDER, nil
}
