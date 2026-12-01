package edgedaemon

import (
	"context"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgelifeline"
)

// CertRenewOptions configures split-CA, flock-serialized 14-day mTLS gateway certificate renewal.
type CertRenewOptions = edgelifeline.CertRenewOptions

// CertRenewResult describes the outcome of a certificate expiration check/renewal pass.
type CertRenewResult = edgelifeline.CertRenewResult

// CheckAndRenewCertificate inspects CertFile and renews it against /gateway/v1/renew if within ThresholdDays.
func CheckAndRenewCertificate(ctx context.Context, opts CertRenewOptions) (CertRenewResult, error) {
	return edgelifeline.CheckAndRenewCertificate(ctx, opts)
}

func (d *Daemon) runCertRenewLoop(ctx context.Context) {
	ticker := time.NewTicker(time.Duration(d.cfg.CertRenewCheckIntervalSec) * time.Second)
	defer ticker.Stop()
	checkOnce := func() {
		res, err := CheckAndRenewCertificate(ctx, CertRenewOptions{
			PlatformBaseURL: d.cfg.PlatformBaseURL,
			GatewayID:       d.cfg.GatewayID,
			ServerName:      d.cfg.ServerName,
			CertFile:        d.cfg.CertFile,
			KeyFile:         d.cfg.KeyFile,
			CAFile:          d.cfg.CAFile,
			GatewayCAFile:   firstNonEmpty(d.cfg.GatewayCAFile, d.cfg.MQTTCAFile, d.cfg.CAFile),
			ThresholdDays:   d.cfg.CertRenewThresholdDays,
			OnRenewed: func(CertRenewResult) {
				if d.tunnelClient != nil {
					d.tunnelClient.ReloadCredentials()
				}
			},
		})
		if err != nil && ctx.Err() == nil {
			d.logger.Warn("edge_cert_renew_check_failed", "error", err.Error())
			return
		}
		if res.Renewed {
			d.logger.Info("edge_cert_renewed", "expires_at", res.ExpiresAt.Format(time.RFC3339))
		}
	}
	checkOnce()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			checkOnce()
		}
	}
}
