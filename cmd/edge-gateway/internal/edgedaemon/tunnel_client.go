package edgedaemon

import "github.com/quanlaihe/hvac-web/libs/edgelifeline"

// TunnelClientOptions configures the gateway outbound reverse tunnel client.
type TunnelClientOptions = edgelifeline.TunnelClientOptions

// TunnelClient maintains an outbound mTLS Upgrade reverse tunnel session.
type TunnelClient = edgelifeline.TunnelClient

// NewTunnelClient validates options and constructs a TunnelClient.
func NewTunnelClient(opts TunnelClientOptions) (*TunnelClient, error) {
	return edgelifeline.NewTunnelClient(opts)
}
