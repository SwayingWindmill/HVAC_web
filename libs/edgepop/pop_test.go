package edgepop

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"math/big"
	"net/http"
	"testing"
	"time"
)

func TestCanonicalGatewayPoPPayloadNormalization(t *testing.T) {
	got := CanonicalGatewayPoPPayload(" get ", "  ", " 1700000000 ", " abc ", " AABB ")
	want := "HVAC-GW-POP-V1\nGET\n/\n1700000000\nabc\naabb"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestSignGatewayRequestPoPVerifiesForECDSAEd25519AndRSA(t *testing.T) {
	now := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	_, edKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		signer crypto.Signer
		verify func(pub crypto.PublicKey, msg, sig []byte) bool
	}{
		{
			name:   "ecdsa",
			signer: ecKey,
			verify: func(pub crypto.PublicKey, msg, sig []byte) bool {
				digest := sha256.Sum256(msg)
				return ecdsa.VerifyASN1(pub.(*ecdsa.PublicKey), digest[:], sig)
			},
		},
		{
			name:   "ed25519",
			signer: edKey,
			verify: func(pub crypto.PublicKey, msg, sig []byte) bool {
				return ed25519.Verify(pub.(ed25519.PublicKey), msg, sig)
			},
		},
		{
			name:   "rsa",
			signer: rsaKey,
			verify: func(pub crypto.PublicKey, msg, sig []byte) bool {
				digest := sha256.Sum256(msg)
				return rsa.VerifyPKCS1v15(pub.(*rsa.PublicKey), crypto.SHA256, digest[:], sig) == nil
			},
		},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			der, err := x509.CreateCertificate(rand.Reader, &x509.Certificate{
				SerialNumber: big.NewInt(int64(i + 1)),
				Subject:      pkix.Name{CommonName: "gw-test"},
				NotBefore:    now.Add(-time.Hour),
				NotAfter:     now.Add(time.Hour),
			}, &x509.Certificate{
				SerialNumber: big.NewInt(1),
				Subject:      pkix.Name{CommonName: "ca-test"},
				NotBefore:    now.Add(-time.Hour),
				NotAfter:     now.Add(time.Hour),
			}, tc.signer.Public(), tc.signer)
			if err != nil {
				t.Fatal(err)
			}
			req, err := http.NewRequest(http.MethodGet, "https://example.com/gateway/v1/tunnel?x=1", nil)
			if err != nil {
				t.Fatal(err)
			}
			if err := SignGatewayRequestPoP(req, der, tc.signer, now); err != nil {
				t.Fatalf("SignGatewayRequestPoP: %v", err)
			}
			ts := req.Header.Get(HeaderGatewayCertPopTimestamp)
			nonce := req.Header.Get(HeaderGatewayCertPopNonce)
			sigB64 := req.Header.Get(HeaderGatewayCertPopSignature)
			if ts != "1796115600" || len(nonce) != 32 || sigB64 == "" {
				t.Fatalf("unexpected headers ts=%q nonce=%q sig=%q", ts, nonce, sigB64)
			}
			sigBytes, err := base64.StdEncoding.DecodeString(sigB64)
			if err != nil {
				t.Fatal(err)
			}
			fp := sha256.Sum256(der)
			canonical := CanonicalGatewayPoPPayload(req.Method, req.URL.RequestURI(), ts, nonce, hex.EncodeToString(fp[:]))
			if !tc.verify(tc.signer.Public(), []byte(canonical), sigBytes) {
				t.Fatalf("signature verification failed")
			}
		})
	}
}
