package gateway

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/libs/registryauth"
)

func TestDemandPolicyRouteMatchingAndAuditMetadata(t *testing.T) {
	siteID := "018f3e00-2000-7000-8000-000000000002"
	path := "/api/v1/sites/" + siteID + "/accounting/demand-policy"

	getRoute, ok := matchPublicAccountingConfigRoute(http.MethodGet, path)
	if !ok || getRoute.write || getRoute.internalPath != "/internal/v1/registry/sites/"+siteID+"/accounting/demand-policy" {
		t.Fatalf("GET demand-policy route = %+v, ok=%v", getRoute, ok)
	}
	putRoute, ok := matchPublicAccountingConfigRoute(http.MethodPut, path)
	if !ok || !putRoute.write || putRoute.allowEmptyBody || putRoute.auditAction != "SITE_DEMAND_POLICY_UPSERTED" || putRoute.targetLabel != "站点需量控制策略" {
		t.Fatalf("PUT demand-policy route = %+v, ok=%v", putRoute, ok)
	}
	for _, disallowed := range []string{http.MethodPost, http.MethodDelete} {
		if _, ok := matchPublicAccountingConfigRoute(disallowed, path); ok {
			t.Fatalf("%s demand-policy must not match", disallowed)
		}
	}
}

func TestDemandPolicyGatewayRBACCSRFAndConflictForwarding(t *testing.T) {
	fix := newRegistryCSRFFixture(t)
	allowBillingManage := true
	var lastCoreMethod, lastCorePath string
	nextCoreStatus := http.StatusOK
	nextCoreBody := `{"tenantId":"` + fix.tenantID + `","siteId":"` + fix.siteID + `","enabled":false,"billingMode":"NONE","monthlyDemandRatePerKW":0,"contractDemandKW":null,"targetDemandKW":0,"warningShare":0.9,"staggerStartIntervalMinutes":15,"note":"","revision":0,"updatedBy":null,"updatedByDisplay":"","createdAt":null,"updatedAt":null}`

	fix.handler.identity.config.IAMHTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		fix.iamCalls.Add(1)
		parent, err := identitycontext.VerifyDelegation(&fix.gatewaySigner.PublicKey, request.Header.Get("X-Delegation-Grant"))
		if err != nil {
			t.Fatalf("verify gateway IAM delegation: %v", err)
		}
		var reqBody registryauth.DecisionRequest
		if err := json.NewDecoder(request.Body).Decode(&reqBody); err != nil {
			t.Fatalf("decode IAM request: %v", err)
		}
		if reqBody.Action == registryauth.ActionBillingManage && !allowBillingManage {
			return jsonTestResponse(http.StatusForbidden, map[string]any{"code": "DENY_ACTION_NOT_GRANTED"}), nil
		}
		claims := registryauth.GrantClaims{
			Issuer:         "spiffe://hvac.local/iam-service",
			Presenter:      "spiffe://hvac.local/platform-gateway",
			Audience:       "platform-core-service",
			PrincipalID:    fix.principalID,
			SubjectIssuer:  parent.SubjectIssuer,
			Subject:        parent.Subject,
			TenantID:       fix.tenantID,
			AllowedSiteIDs: []string{fix.siteID},
			Actions:        []registryauth.Action{reqBody.Action},
			PolicyRevision: "registry-write:1/iam:1",
			DecisionReason: registryauth.ReasonAllowSiteRole,
			SessionID:      parent.SessionID,
			ParentTokenID:  parent.TokenID,
			IssuedAt:       fix.now.Unix(),
			ExpiresAt:      fix.now.Add(30 * time.Second).Unix(),
			TokenID:        randomURLToken(16),
		}
		return telemetryJSONResponse(http.StatusOK, registryauth.DecisionResponse{
			Decision: registryauth.Decision{
				Allowed:        true,
				PrincipalID:    fix.principalID,
				SubjectIssuer:  parent.SubjectIssuer,
				Subject:        parent.Subject,
				TenantID:       fix.tenantID,
				AllowedSiteIDs: []string{fix.siteID},
				Actions:        []registryauth.Action{reqBody.Action},
				PolicyRevision: "registry-write:1/iam:1",
				ReasonCode:     registryauth.ReasonAllowSiteRole,
				DecidedAt:      fix.now.Format(time.RFC3339Nano),
			},
			DelegationGrant: commandUnsignedRegistryGrant(claims),
		}), nil
	})}

	fix.handler.registry = newRegistryController(&RegistryConfig{
		CoreBaseURL: "https://core.example.test",
		CoreHTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			fix.coreCalls.Add(1)
			lastCoreMethod = request.Method
			lastCorePath = request.URL.Path
			return &http.Response{
				StatusCode: nextCoreStatus,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(nextCoreBody)),
			}, nil
		})},
		CoreTimeout: time.Second,
	})

	policyPath := "/api/v1/sites/" + fix.siteID + "/accounting/demand-policy"
	validBody := `{"enabled":true,"billingMode":"MONTHLY_MAX_KW","monthlyDemandRatePerKW":38.5,"targetDemandKW":900,"meta":{"expectedRevision":0,"idempotencyKey":"demand-gw-save-001","reason":"Enable demand cap"}}`

	noCSRFReq := httptest.NewRequest(http.MethodPut, policyPath, strings.NewReader(validBody))
	noCSRFReq.Header.Set("Content-Type", "application/json")
	fix.authenticate(noCSRFReq, false)
	noCSRFRec := httptest.NewRecorder()
	fix.handler.ServeHTTP(noCSRFRec, noCSRFReq)
	assertRegistryProblem(t, noCSRFRec, http.StatusForbidden, "CSRF_INVALID")
	if fix.coreCalls.Load() != 0 {
		t.Fatalf("CSRF failure reached Core %d times", fix.coreCalls.Load())
	}

	getReq := httptest.NewRequest(http.MethodGet, policyPath, nil)
	fix.authenticate(getReq, true)
	getRec := httptest.NewRecorder()
	fix.handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK || lastCoreMethod != http.MethodGet || lastCorePath != "/internal/v1/registry/sites/"+fix.siteID+"/accounting/demand-policy" {
		t.Fatalf("GET demand-policy failed: status=%d method=%s path=%s body=%s", getRec.Code, lastCoreMethod, lastCorePath, getRec.Body.String())
	}

	putReq := httptest.NewRequest(http.MethodPut, policyPath, strings.NewReader(validBody))
	putReq.Header.Set("Content-Type", "application/json")
	fix.authenticate(putReq, true)
	putRec := httptest.NewRecorder()
	fix.handler.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK || lastCoreMethod != http.MethodPut {
		t.Fatalf("PUT demand-policy failed: status=%d method=%s body=%s", putRec.Code, lastCoreMethod, putRec.Body.String())
	}

	nextCoreStatus = http.StatusConflict
	nextCoreBody = `{"type":"about:blank","title":"Conflict","status":409,"code":"REGISTRY_REVISION_CONFLICT","detail":"stale revision","retryable":false}`
	conflictReq := httptest.NewRequest(http.MethodPut, policyPath, strings.NewReader(validBody))
	conflictReq.Header.Set("Content-Type", "application/json")
	fix.authenticate(conflictReq, true)
	conflictRec := httptest.NewRecorder()
	fix.handler.ServeHTTP(conflictRec, conflictReq)
	assertRegistryProblem(t, conflictRec, http.StatusConflict, "REGISTRY_REVISION_CONFLICT")

	allowBillingManage = false
	beforeCore := fix.coreCalls.Load()
	forbidReq := httptest.NewRequest(http.MethodPut, policyPath, strings.NewReader(validBody))
	forbidReq.Header.Set("Content-Type", "application/json")
	fix.authenticate(forbidReq, true)
	forbidRec := httptest.NewRecorder()
	fix.handler.ServeHTTP(forbidRec, forbidReq)
	assertRegistryProblem(t, forbidRec, http.StatusForbidden, "BILLING_MANAGE_FORBIDDEN")
	if fix.coreCalls.Load() != beforeCore {
		t.Fatal("forbidden request reached Core")
	}
}
