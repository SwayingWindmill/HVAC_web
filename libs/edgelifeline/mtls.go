package edgelifeline

import (
	"crypto"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgepop"
)

// TLSIdentity holds loaded mTLS client certificate material and optional CA trust pool.
type TLSIdentity struct {
	Certificate tls.Certificate
	LeafDER     []byte
	Signer      crypto.Signer
	RootCAs     *x509.CertPool
	CAPEM       []byte
}

// LoadTLSIdentity loads caFile (optional; empty falls back to OS trust store) and optional
// client certFile/keyFile pair for gateway mTLS and PoP signing.
func LoadTLSIdentity(caFile, certFile, keyFile string) (TLSIdentity, error) {
	var (
		roots *x509.CertPool
		caPEM []byte
	)
	if caPath := strings.TrimSpace(caFile); caPath != "" {
		rawCA, err := os.ReadFile(caPath)
		if err != nil {
			return TLSIdentity{}, fmt.Errorf("read CA certificate %s: %w", caPath, err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(rawCA) {
			return TLSIdentity{}, fmt.Errorf("invalid CA PEM in %s", caPath)
		}
		roots = pool
		caPEM = rawCA
	}

	certPath := strings.TrimSpace(certFile)
	keyPath := strings.TrimSpace(keyFile)
	if certPath == "" || keyPath == "" {
		return TLSIdentity{RootCAs: roots, CAPEM: caPEM}, nil
	}

	pair, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		return TLSIdentity{}, fmt.Errorf("load gateway key pair: %w", err)
	}
	if len(pair.Certificate) == 0 {
		return TLSIdentity{}, errors.New("gateway certificate contains no X.509 certificates")
	}
	signer, ok := pair.PrivateKey.(crypto.Signer)
	if !ok {
		return TLSIdentity{}, errors.New("gateway private key does not implement crypto.Signer")
	}
	return TLSIdentity{
		Certificate: pair,
		LeafDER:     pair.Certificate[0],
		Signer:      signer,
		RootCAs:     roots,
		CAPEM:       caPEM,
	}, nil
}

// NewMTLSClientConfig constructs a TLS 1.2+ client config from disk certificate files.
func NewMTLSClientConfig(caFile, certFile, keyFile, serverName string) (*tls.Config, TLSIdentity, error) {
	id, err := LoadTLSIdentity(caFile, certFile, keyFile)
	if err != nil {
		return nil, TLSIdentity{}, err
	}
	tlsCfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		RootCAs:    id.RootCAs,
		ServerName: strings.TrimSpace(serverName),
	}
	if len(id.Certificate.Certificate) > 0 {
		tlsCfg.Certificates = []tls.Certificate{id.Certificate}
	}
	return tlsCfg, id, nil
}

// NewMTLSHTTPClient constructs a bounded-timeout HTTP client using NewMTLSClientConfig.
func NewMTLSHTTPClient(caFile, certFile, keyFile, serverName string, timeout time.Duration) (*http.Client, TLSIdentity, error) {
	tlsCfg, id, err := NewMTLSClientConfig(caFile, certFile, keyFile, serverName)
	if err != nil {
		return nil, TLSIdentity{}, err
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			TLSClientConfig: tlsCfg,
		},
	}, id, nil
}

// SignHTTPPoPIfPresent signs req using id's leaf certificate and private key if loaded.
func SignHTTPPoPIfPresent(req *http.Request, id TLSIdentity, now time.Time) error {
	if len(id.LeafDER) == 0 || id.Signer == nil {
		return nil
	}
	return edgepop.SignGatewayRequestPoP(req, id.LeafDER, id.Signer, now)
}

// CertFileFingerprintSHA256 reads certFile and returns the lowercase SHA-256 hex digest of its leaf certificate DER.
func CertFileFingerprintSHA256(certFile string) (string, error) {
	raw, err := os.ReadFile(strings.TrimSpace(certFile))
	if err != nil {
		return "", err
	}
	leaf, err := ParseSinglePEMCert(raw)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(leaf.Raw)
	return hex.EncodeToString(sum[:]), nil
}

// ParseSinglePEMCert decodes and parses the first CERTIFICATE PEM block from rawPEM.
func ParseSinglePEMCert(rawPEM []byte) (*x509.Certificate, error) {
	block, _ := pem.Decode(rawPEM)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, errors.New("expected CERTIFICATE PEM block")
	}
	return x509.ParseCertificate(block.Bytes)
}

// WriteFileAtomic writes content safely to targetPath via a unique CreateTemp file in the
// destination directory, chmod, fsync, and atomic os.Rename.
func WriteFileAtomic(targetPath string, content []byte, mode os.FileMode) error {
	cleanTarget := filepath.Clean(strings.TrimSpace(targetPath))
	dir := filepath.Dir(cleanTarget)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(cleanTarget)+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	for written := 0; written < len(content); {
		n, writeErr := tmp.Write(content[written:])
		written += n
		if writeErr != nil {
			_ = tmp.Close()
			return writeErr
		}
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, cleanTarget); err != nil {
		return err
	}
	cleanup = false
	if dirHandle, openErr := os.Open(dir); openErr == nil {
		_ = dirHandle.Sync()
		_ = dirHandle.Close()
	}
	return nil
}
