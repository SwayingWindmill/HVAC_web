package edgedaemon

import (
	"net/http"
	"os"
	"time"

	"github.com/quanlaihe/hvac-web/libs/edgelifeline"
)

type tlsIdentity = edgelifeline.TLSIdentity

func loadTLSIdentity(caFile, certFile, keyFile string) (tlsIdentity, error) {
	return edgelifeline.LoadTLSIdentity(caFile, certFile, keyFile)
}

func newMTLSHTTPClient(caFile, certFile, keyFile, serverName string, timeout time.Duration) (*http.Client, tlsIdentity, error) {
	return edgelifeline.NewMTLSHTTPClient(caFile, certFile, keyFile, serverName, timeout)
}

func signHTTPPoPIfPresent(req *http.Request, id tlsIdentity, now time.Time) error {
	return edgelifeline.SignHTTPPoPIfPresent(req, id, now)
}

func writeFileAtomic(targetPath string, content []byte, mode os.FileMode) error {
	return edgelifeline.WriteFileAtomic(targetPath, content, mode)
}
