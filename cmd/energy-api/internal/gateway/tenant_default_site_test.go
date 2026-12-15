package gateway_test

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/cmd/energy-api/internal/gateway"
	"github.com/quanlaihe/hvac-web/cmd/energy-api/internal/platformapi"
	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/modules/audit/pkg/auditserver"
	"github.com/quanlaihe/hvac-web/modules/iam/pkg/iamserver"
)

const defaultSiteSongyaxuanID = "01a14000-1000-7000-8000-000000000001"

func putAsUser(t *testing.T, client *http.Client, harness *authHarness, csrfToken, path, body, contentType string) *http.Response {
	t.Helper()
	request, _ := http.NewRequest(http.MethodPut, harness.gatewayURL+path, bytes.NewReader([]byte(body)))
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	request.Header.Set("Origin", harness.gatewayURL)
	if csrfToken != "" {
		request.Header.Set("X-CSRF-Token", csrfToken)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = response.Body.Close() })
	return response
}

func newDefaultSiteHarness(t *testing.T, onMutation func(map[string]any) (int, any)) (*authHarness, *capturedUserAdminAudit) {
	t.Helper()
	captured := &capturedUserAdminAudit{}
	defaultSiteID := ""
	iam := &fakeIAMAdmin{}
	directory := &fakeUserDirectory{
		enabled:     map[string]bool{},
		mfaEnabled:  map[string]bool{},
		lockedUntil: map[string]*time.Time{},
		omitUsers:   map[string]bool{},
	}

	harness := buildAuthHarnessWithGatewayConfig(
		t,
		func(clientSPIFFEID string) http.Handler {
			base := iam.wrap(iamserver.NewHandler(iamserver.Config{
				AllowedWorkloadSPIFFE:       clientSPIFFEID,
				Audience:                    "iam-service",
				PrincipalCapabilityResolver: readerCapabilityResolver{},
			}))
			return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				if request.URL.Path == "/internal/v1/admin/mutations" && delegatedSubject(request) == "fixture-admin" {
					var mutation map[string]any
					if err := json.NewDecoder(request.Body).Decode(&mutation); err != nil {
						t.Fatal(err)
					}
					if mutation["operation"] == "tenant.default-site.set" {
						if onMutation != nil {
							if status, body := onMutation(mutation); status != 0 {
								writer.Header().Set("Content-Type", "application/problem+json")
								writer.WriteHeader(status)
								_ = json.NewEncoder(writer).Encode(body)
								return
							}
						}
						rawSite, _ := mutation["siteId"].(string)
						defaultSiteID = rawSite
						writer.Header().Set("Content-Type", "application/json")
						_ = json.NewEncoder(writer).Encode(map[string]any{
							"resourceId":     userAdminActorID,
							"revision":       2,
							"policyRevision": "authrev:2",
							"auditEventId":   "audit-1",
						})
						return
					}
				}
				if request.URL.Path == iamserver.CurrentPrincipalPath {
					rec := httptest.NewRecorder()
					base.ServeHTTP(rec, request)
					if rec.Code == http.StatusOK && defaultSiteID != "" {
						var principal identitycontext.InternalPrincipalResponse
						if err := json.Unmarshal(rec.Body.Bytes(), &principal); err == nil {
							principal.Context.DefaultSiteID = defaultSiteID
							writer.Header().Set("Content-Type", "application/json")
							writer.WriteHeader(http.StatusOK)
							_ = json.NewEncoder(writer).Encode(principal)
							return
						}
					}
					for key, vals := range rec.Header() {
						for _, val := range vals {
							writer.Header().Add(key, val)
						}
					}
					writer.WriteHeader(rec.Code)
					_, _ = writer.Write(rec.Body.Bytes())
					return
				}
				base.ServeHTTP(writer, request)
			})
		},
		nil,
		nil,
		func(config *gateway.IdentityConfig) {
			config.UserDirectory = directory
			now := time.Now().UTC()
			uri, err := url.Parse(config.ExecutingWorkloadSPIFFE)
			if err != nil {
				t.Fatal(err)
			}
			template := &x509.Certificate{
				SerialNumber: big.NewInt(102),
				Subject:      pkix.Name{CommonName: "platform-gateway"},
				NotBefore:    now.Add(-time.Hour),
				NotAfter:     now.Add(24 * time.Hour),
				KeyUsage:     x509.KeyUsageDigitalSignature,
				URIs:         []*url.URL{uri},
			}
			der, err := x509.CreateCertificate(rand.Reader, template, template, config.DelegationSigner.Public(), config.DelegationSigner)
			if err != nil {
				t.Fatal(err)
			}
			cert, err := x509.ParseCertificate(der)
			if err != nil {
				t.Fatal(err)
			}
			auditHandler := auditserver.NewHandler(auditserver.Config{
				Store:                 captured,
				DomainWriter:          captured,
				AllowedWorkloadSPIFFE: config.ExecutingWorkloadSPIFFE,
				Now:                   func() time.Time { return time.Now().UTC() },
			})
			config.AuditURL = "https://audit.example.test"
			config.AuditAudience = "audit-ledger-service"
			config.AuditHTTPClient = &http.Client{
				Transport: roundTripHandlerFunc(func(req *http.Request) (*http.Response, error) {
					clone := req.Clone(req.Context())
					clone.TLS = &tls.ConnectionState{
						PeerCertificates: []*x509.Certificate{cert},
						VerifiedChains:   [][]*x509.Certificate{{cert}},
					}
					rr := httptest.NewRecorder()
					auditHandler.ServeHTTP(rr, clone)
					return rr.Result(), nil
				}),
			}
		},
	)
	iam.issuer = harness.oidcServer.URL
	return harness, captured
}

func TestTenantDefaultSiteLifecycleValidationAndAudit(t *testing.T) {
	var returnMissing bool
	harness, captured := newDefaultSiteHarness(t, func(mutation map[string]any) (int, any) {
		if returnMissing {
			return http.StatusNotFound, map[string]any{"code": "IAM_ADMIN_RESOURCE_NOT_FOUND"}
		}
		return 0, nil
	})

	admin := harness.browserClient(t)
	adminPrincipal, _ := loginAndReadPrincipal(t, admin, harness.gatewayURL, "admin")
	user := harness.browserClient(t)
	userPrincipal, _ := loginAndReadPrincipal(t, user, harness.gatewayURL, "")

	// Non-admin is forbidden.
	forbidden := putAsUser(t, user, harness, userPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":"`+defaultSiteSongyaxuanID+`"}`, "application/json")
	assertProblemCode(t, forbidden, http.StatusForbidden, "IAM_ADMIN_FORBIDDEN")

	// Missing CSRF is rejected.
	noCSRF := putAsUser(t, admin, harness, "", "/api/v1/iam/tenant/default-site", `{"siteId":"`+defaultSiteSongyaxuanID+`"}`, "application/json")
	assertProblemCode(t, noCSRF, http.StatusForbidden, "CSRF_TOKEN_INVALID")

	// Non-JSON content type returns 415.
	wrongType := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":null}`, "text/plain")
	assertProblemCode(t, wrongType, http.StatusUnsupportedMediaType, "CONTENT_TYPE_UNSUPPORTED")

	// Missing siteId key or invalid UUIDv7 returns 400.
	missingKey := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{}`, "application/json")
	assertProblemCode(t, missingKey, http.StatusBadRequest, "USER_ADMIN_REQUEST_INVALID")

	badUUID := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":"not-a-uuid"}`, "application/json")
	assertProblemCode(t, badUUID, http.StatusBadRequest, "USER_ADMIN_REQUEST_INVALID")

	// Unknown site returns 404.
	returnMissing = true
	notFound := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":"`+defaultSiteSongyaxuanID+`"}`, "application/json")
	assertProblemCode(t, notFound, http.StatusNotFound, "IAM_ADMIN_RESOURCE_NOT_FOUND")
	returnMissing = false

	// Admin sets default site -> 200 with updated context.defaultSiteId.
	setResp := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":"`+defaultSiteSongyaxuanID+`"}`, "application/json")
	if setResp.StatusCode != http.StatusOK {
		t.Fatalf("set status = %d", setResp.StatusCode)
	}
	var updated platformapi.CurrentPrincipalResponse
	if err := json.NewDecoder(setResp.Body).Decode(&updated); err != nil {
		t.Fatal(err)
	}
	if updated.Context.DefaultSiteID != defaultSiteSongyaxuanID {
		t.Fatalf("defaultSiteId = %q, want %q", updated.Context.DefaultSiteID, defaultSiteSongyaxuanID)
	}

	// Admin clears default site with null -> 200 with omitted defaultSiteId.
	clearResp := putAsUser(t, admin, harness, adminPrincipal.Session.CSRFToken, "/api/v1/iam/tenant/default-site", `{"siteId":null}`, "application/json")
	if clearResp.StatusCode != http.StatusOK {
		t.Fatalf("clear status = %d", clearResp.StatusCode)
	}
	var cleared platformapi.CurrentPrincipalResponse
	if err := json.NewDecoder(clearResp.Body).Decode(&cleared); err != nil {
		t.Fatal(err)
	}
	if cleared.Context.DefaultSiteID != "" {
		t.Fatalf("expected cleared defaultSiteId, got %q", cleared.Context.DefaultSiteID)
	}

	// Verify domain audit events emitted without leaking raw site UUID into summary.
	events, payloads := captured.list()
	var succeededCount int
	for i, ev := range events {
		if ev.Action == "IAM_TENANT_DEFAULT_SITE_UPDATED" && ev.Outcome == "SUCCEEDED" {
			succeededCount++
			if ev.Category != auditserver.AggregateTypeIAMAdmin {
				t.Fatalf("unexpected category = %q", ev.Category)
			}
			if bytes.Contains(payloads[i], []byte(defaultSiteSongyaxuanID)) || strings.Contains(string(ev.ChangeSummary), defaultSiteSongyaxuanID) {
				t.Fatalf("audit summary leaked raw UUID: %s", payloads[i])
			}
		}
	}
	if succeededCount != 2 {
		t.Fatalf("expected 2 succeeded IAM_TENANT_DEFAULT_SITE_UPDATED audits, got %d", succeededCount)
	}
}
