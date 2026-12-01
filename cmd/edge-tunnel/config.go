package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/edgetunnel"
	"github.com/quanlaihe/hvac-web/libs/uuidv7"
)

const (
	defaultPingIntervalSec        = 25
	minPingIntervalSec            = 5
	maxPingIntervalSec            = 110
	defaultCertRenewIntervalSec   = 43200
	minCertRenewCheckIntervalSec  = 60
	defaultCertRenewThresholdDays = 14
	minCertRenewThresholdDays     = 1
	maxCertRenewThresholdDays     = 90
	defaultCertWatchIntervalSec   = 60
	minCertWatchIntervalSec       = 5
	defaultTunnelConfigFilePath   = "/opt/hvac-edge-tunnel/config.json"
)

// Config defines the minimal, stateless runtime configuration for hvac-edge-tunnel.
type Config struct {
	GatewayID                 string   `json:"gatewayId"`
	PlatformBaseURL           string   `json:"platformBaseUrl"`
	ServerName                string   `json:"serverName,omitempty"`
	CAFile                    string   `json:"caFile,omitempty"`
	GatewayCAFile             string   `json:"gatewayCaFile,omitempty"`
	CertFile                  string   `json:"certFile"`
	KeyFile                   string   `json:"keyFile"`
	AllowedTargetPorts        []uint16 `json:"allowedTargetPorts,omitempty"`
	PingIntervalSec           int      `json:"pingIntervalSec,omitempty"`
	CertRenewEnabled          *bool    `json:"certRenewEnabled,omitempty"`
	CertRenewCheckIntervalSec int      `json:"certRenewCheckIntervalSec,omitempty"`
	CertRenewThresholdDays    int      `json:"certRenewThresholdDays,omitempty"`
	CertWatchIntervalSec      int      `json:"certWatchIntervalSec,omitempty"`
}

// LoadConfig reads, strictly decodes, applies safe defaults, and validates an edge-tunnel config file.
func LoadConfig(path string) (Config, error) {
	trimmedPath := strings.TrimSpace(path)
	if trimmedPath == "" {
		return Config{}, errors.New("config file path is required")
	}
	raw, err := os.ReadFile(trimmedPath)
	if err != nil {
		return Config{}, fmt.Errorf("read edge-tunnel config %s: %w", trimmedPath, err)
	}
	return ParseConfig(raw)
}

// ParseConfig strictly decodes JSON config bytes, rejects unknown fields, applies defaults, and validates.
func ParseConfig(raw []byte) (Config, error) {
	dec := json.NewDecoder(bytes.NewReader(bytes.TrimSpace(raw)))
	dec.DisallowUnknownFields()
	var cfg Config
	if err := dec.Decode(&cfg); err != nil {
		return Config{}, fmt.Errorf("decode edge-tunnel config: %w", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		return Config{}, errors.New("edge-tunnel config contains trailing JSON")
	}
	cfg.ApplyDefaults()
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// ApplyDefaults populates safe production defaults for omitted optional fields.
func (c *Config) ApplyDefaults() {
	if c == nil {
		return
	}
	c.GatewayID = strings.ToLower(strings.TrimSpace(c.GatewayID))
	c.PlatformBaseURL = strings.TrimSpace(c.PlatformBaseURL)
	c.ServerName = strings.TrimSpace(c.ServerName)
	c.CAFile = strings.TrimSpace(c.CAFile)
	c.GatewayCAFile = strings.TrimSpace(c.GatewayCAFile)
	c.CertFile = strings.TrimSpace(c.CertFile)
	c.KeyFile = strings.TrimSpace(c.KeyFile)

	if len(c.AllowedTargetPorts) == 0 {
		c.AllowedTargetPorts = []uint16{edgetunnel.SSHTargetPort}
	}
	if c.PingIntervalSec == 0 {
		c.PingIntervalSec = defaultPingIntervalSec
	}
	if c.CertRenewCheckIntervalSec == 0 {
		c.CertRenewCheckIntervalSec = defaultCertRenewIntervalSec
	}
	if c.CertRenewThresholdDays == 0 {
		c.CertRenewThresholdDays = defaultCertRenewThresholdDays
	}
	if c.CertWatchIntervalSec == 0 {
		c.CertWatchIntervalSec = defaultCertWatchIntervalSec
	}
}

// IsCertRenewEnabled reports whether periodic 14-day gateway certificate renewal is active.
func (c Config) IsCertRenewEnabled() bool {
	return c.CertRenewEnabled == nil || *c.CertRenewEnabled
}

// Validate enforces all fail-closed configuration invariants.
func (c Config) Validate() error {
	if !uuidv7.IsValid(strings.ToLower(strings.TrimSpace(c.GatewayID))) {
		return errors.New("edge-tunnel config requires a valid UUIDv7 gatewayId")
	}
	parsedURL, err := url.Parse(strings.TrimSpace(c.PlatformBaseURL))
	if err != nil || (parsedURL.Scheme != "https" && parsedURL.Scheme != "http") || strings.TrimSpace(parsedURL.Host) == "" {
		return fmt.Errorf("invalid platformBaseUrl %q", c.PlatformBaseURL)
	}
	if strings.TrimSpace(c.CertFile) == "" {
		return errors.New("edge-tunnel config requires certFile")
	}
	if strings.TrimSpace(c.KeyFile) == "" {
		return errors.New("edge-tunnel config requires keyFile")
	}
	if len(c.AllowedTargetPorts) == 0 {
		return errors.New("edge-tunnel config requires at least one allowedTargetPorts entry")
	}
	for _, port := range c.AllowedTargetPorts {
		if !edgetunnel.IsSupportedTargetPort(port) {
			return fmt.Errorf("allowedTargetPorts contains unsupported port %d", port)
		}
	}
	if c.PingIntervalSec < minPingIntervalSec || c.PingIntervalSec > maxPingIntervalSec {
		return fmt.Errorf("pingIntervalSec %d must be in [%d,%d] (strictly below nginx proxy_read_timeout 120s)", c.PingIntervalSec, minPingIntervalSec, maxPingIntervalSec)
	}
	if c.CertRenewCheckIntervalSec < minCertRenewCheckIntervalSec {
		return fmt.Errorf("certRenewCheckIntervalSec %d must be >= %d", c.CertRenewCheckIntervalSec, minCertRenewCheckIntervalSec)
	}
	if c.CertRenewThresholdDays < minCertRenewThresholdDays || c.CertRenewThresholdDays > maxCertRenewThresholdDays {
		return fmt.Errorf("certRenewThresholdDays %d must be in [%d,%d]", c.CertRenewThresholdDays, minCertRenewThresholdDays, maxCertRenewThresholdDays)
	}
	if c.CertWatchIntervalSec < minCertWatchIntervalSec {
		return fmt.Errorf("certWatchIntervalSec %d must be >= %d", c.CertWatchIntervalSec, minCertWatchIntervalSec)
	}
	if c.IsCertRenewEnabled() && strings.TrimSpace(c.GatewayCAFile) == "" && strings.TrimSpace(c.CAFile) == "" {
		return errors.New("certRenewEnabled requires gatewayCaFile or caFile to pin the Gateway CA")
	}
	return nil
}
