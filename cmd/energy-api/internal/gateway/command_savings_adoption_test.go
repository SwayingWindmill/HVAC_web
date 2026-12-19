package gateway

import (
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/commandauth"
	"github.com/quanlaihe/hvac-web/libs/commandmodel"
	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/libs/ownershipregistry"
)

func TestIsMVSavingsCommandStatusPath(t *testing.T) {
	siteID := "01990000-5000-7000-8000-000000000001"
	cmdID := "22990000-7000-4000-8000-000000000001"
	if !IsMVSavingsCommandStatusPath("/api/v1/sites/" + siteID + "/savings/command-status/" + cmdID) {
		t.Fatal("expected exact command-status path to match")
	}
	for _, bad := range []string{
		"/api/v1/sites/" + siteID + "/savings/command-status/" + cmdID + "/",
		"/api/v1/sites/" + siteID + "/savings/command-status",
		"/api/v1/sites/" + siteID + "/savings/measures/" + cmdID,
		"/api/v1/sites//savings/command-status/" + cmdID,
	} {
		if IsMVSavingsCommandStatusPath(bad) {
			t.Fatalf("unexpected match for %q", bad)
		}
	}
}

func TestGatewayMVSavingsCommandStatusRequiresMVIdentityAndSiteScope(t *testing.T) {
	fixture := newCommandGatewayFixture(t)
	commandID := "22990000-7000-4000-8000-000000000042"
	otherSiteID := "01990000-5000-7000-8000-0000000000ff"
	path := "/api/v1/sites/" + fixture.siteID + "/savings/command-status/" + commandID

	var commandStatus atomic.Value
	commandStatus.Store("SUCCEEDED")
	var commandSite atomic.Value
	commandSite.Store(fixture.siteID)
	fixture.handler.command.httpClient = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if req.Method == http.MethodGet && req.URL.Path == internalCommandsPath+"/"+commandID {
				token := req.Header.Get("X-Command-Read-Context")
				claims, err := identitycontext.VerifyDelegation(&fixture.gatewaySigner.PublicKey, token)
				if err != nil {
					t.Fatalf("invalid X-Command-Read-Context: %v", err)
				}
				if claims.TenantID != fixture.tenantID || len(claims.Actions) != 1 || claims.Actions[0] != "command:read" ||
					len(claims.Scopes) != 2 || claims.Scopes[0] != "tenant:"+fixture.tenantID || claims.Scopes[1] != "command:"+commandID {
					t.Fatalf("unexpected read claims: %+v", claims)
				}
				st := commandStatus.Load().(string)
				site := commandSite.Load().(string)
				return jsonHTTPResponse(http.StatusOK, `{"schemaVersion":1,"commandId":"`+commandID+`","tenantId":"`+fixture.tenantID+`","siteId":"`+site+`","deviceId":"`+fixture.deviceID+`","pointId":"`+fixture.commandPointID+`","capability":"SET_TEMPERATURE_SETPOINT","capabilityRevision":"capability:set-temperature-setpoint:v1","status":"`+st+`","risk":"LOW","approvalPolicy":"NONE","approvalCount":0,"requiredApprovalCount":0,"parameters":{"setpointC":23.5},"deviceCommandSequence":1,"version":2,"snapshotRevision":1,"transitions":[{"toStatus":"QUEUED","reason":"SUBMITTED","actorType":"WORKLOAD","occurredAt":"2026-07-26T14:58:00Z","version":1},{"fromStatus":"QUEUED","toStatus":"`+st+`","reason":"DONE","actorType":"WORKLOAD","occurredAt":"2026-07-26T14:59:30Z","version":2}],"createdAt":"2026-07-26T14:58:00Z","updatedAt":"2026-07-26T14:59:30Z"}`), nil
			}
			return jsonHTTPResponse(http.StatusNotFound, `{}`), nil
		}),
	}

	// Reject wrong SPIFFE ID, unverified TLS, and proxied request.
	wrong := httptest.NewRequest(http.MethodGet, path, nil)
	wrong.Header.Set("X-Tenant-ID", fixture.tenantID)
	wrong.TLS = verifiedWorkloadTLSState(t, "spiffe://hvac.local/report-service")
	wrongRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(wrongRec, wrong)
	assertProblemCode(t, wrongRec, http.StatusForbidden, "MV_WORKLOAD_FORBIDDEN")

	unverified := httptest.NewRequest(http.MethodGet, path, nil)
	unverified.Header.Set("X-Tenant-ID", fixture.tenantID)
	unverified.TLS = &tls.ConnectionState{}
	unverifiedRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(unverifiedRec, unverified)
	assertProblemCode(t, unverifiedRec, http.StatusForbidden, "MV_WORKLOAD_FORBIDDEN")

	proxied := httptest.NewRequest(http.MethodGet, path, nil)
	proxied.Header.Set("X-Tenant-ID", fixture.tenantID)
	proxied.Header.Set("X-Forwarded-For", "198.51.100.1")
	proxied.TLS = verifiedWorkloadTLSState(t, defaultMVWorkloadID)
	proxiedRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(proxiedRec, proxied)
	assertProblemCode(t, proxiedRec, http.StatusForbidden, "MV_WORKLOAD_FORBIDDEN")

	// Valid mTLS call returns settled SUCCEEDED status with transition executedAt.
	okReq := httptest.NewRequest(http.MethodGet, path, nil)
	okReq.Header.Set("X-Tenant-ID", fixture.tenantID)
	okReq.TLS = verifiedWorkloadTLSState(t, defaultMVWorkloadID)
	okRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", okRec.Code, okRec.Body.String())
	}
	var out mvCommandStatusResponse
	if err := json.NewDecoder(okRec.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.CommandID != commandID || out.Status != "SUCCEEDED" || !out.Settled || out.ExecutedAt == nil || out.ExecutedAt.Format(time.RFC3339) != "2026-07-26T14:59:30Z" {
		t.Fatalf("unexpected response: %+v", out)
	}

	// OUTCOME_UNKNOWN is not settled and carries no executedAt.
	commandStatus.Store("OUTCOME_UNKNOWN")
	unkReq := httptest.NewRequest(http.MethodGet, path, nil)
	unkReq.Header.Set("X-Tenant-ID", fixture.tenantID)
	unkReq.TLS = verifiedWorkloadTLSState(t, defaultMVWorkloadID)
	unkRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(unkRec, unkReq)
	var unkOut mvCommandStatusResponse
	if err := json.NewDecoder(unkRec.Body).Decode(&unkOut); err != nil || unkOut.Settled || unkOut.ExecutedAt != nil {
		t.Fatalf("unexpected OUTCOME_UNKNOWN response: %+v err=%v", unkOut, err)
	}

	// Cross-site mismatch fails closed with 404.
	commandStatus.Store("SUCCEEDED")
	commandSite.Store(otherSiteID)
	crossReq := httptest.NewRequest(http.MethodGet, path, nil)
	crossReq.Header.Set("X-Tenant-ID", fixture.tenantID)
	crossReq.TLS = verifiedWorkloadTLSState(t, defaultMVWorkloadID)
	crossRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(crossRec, crossReq)
	assertProblemCode(t, crossRec, http.StatusNotFound, "RESOURCE_NOT_FOUND")
}

func TestGatewayCreateCommandForwardsCandidateCitationWithoutBlockingOnMVFailure(t *testing.T) {
	fixture := newCommandGatewayFixture(t)
	var mvCalls atomic.Int32
	var mvStatus atomic.Int32
	mvStatus.Store(http.StatusCreated)
	var gotPath, gotHeader string
	var gotBody map[string]any

	fixture.handler.intelligence = &intelligenceController{
		mvBaseURL: "https://mv-service:19096",
		ownerHTTPClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			mvCalls.Add(1)
			gotPath = req.URL.Path
			gotHeader = req.Header.Get(mvOwner.header)
			_ = json.NewDecoder(req.Body).Decode(&gotBody)
			return jsonHTTPResponse(int(mvStatus.Load()), `{}`), nil
		})},
	}

	body := `{"assetId":"` + fixture.assetID + `","commandPointId":"` + fixture.commandPointID + `","parameters":{"setpointC":23.5},"candidateCitation":{"source":"SUPPLY_SETPOINT","referenceId":"rec-1","name":"供水温度 7 → 8 °C","kind":"SETPOINT_RESET","evidence":"优化建议"}}`
	req := httptest.NewRequest(http.MethodPost, publicCommandsPath, strings.NewReader(body))
	fixture.authenticate(req, true)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "command-citation-1")
	rec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if mvCalls.Load() != 1 || gotPath != "/v1/sites/"+fixture.siteID+"/savings/candidate-dispatches" {
		t.Fatalf("mvCalls=%d gotPath=%s", mvCalls.Load(), gotPath)
	}
	claims, err := identitycontext.VerifyDelegation(&fixture.gatewaySigner.PublicKey, gotHeader)
	if err != nil || claims.Audience != "mv-service" || len(claims.Actions) != 1 || claims.Actions[0] != mvWriteAction {
		t.Fatalf("unexpected X-MV-Context claims=%+v err=%v", claims, err)
	}
	if gotBody["candidateSource"] != "SUPPLY_SETPOINT" || gotBody["candidateRef"] != "rec-1" {
		t.Fatalf("unexpected forwarded body: %+v", gotBody)
	}

	// Downstream mv-service outage MUST NOT fail the command submission.
	mvStatus.Store(http.StatusServiceUnavailable)
	req2 := httptest.NewRequest(http.MethodPost, publicCommandsPath, strings.NewReader(body))
	fixture.authenticate(req2, true)
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Idempotency-Key", "command-citation-2")
	rec2 := httptest.NewRecorder()
	fixture.handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusAccepted || mvCalls.Load() != 2 {
		t.Fatalf("mv failure broke command submit: status=%d mvCalls=%d body=%s", rec2.Code, mvCalls.Load(), rec2.Body.String())
	}

	// Invalid citation fails validation before calling command-service or mv-service.
	badBody := `{"assetId":"` + fixture.assetID + `","commandPointId":"` + fixture.commandPointID + `","parameters":{"setpointC":23.5},"candidateCitation":{"source":"BAD","referenceId":"rec-1","name":"x","kind":"SETPOINT_RESET"}}`
	badReq := httptest.NewRequest(http.MethodPost, publicCommandsPath, strings.NewReader(badBody))
	fixture.authenticate(badReq, true)
	badReq.Header.Set("Content-Type", "application/json")
	badReq.Header.Set("Idempotency-Key", "command-citation-bad")
	badRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(badRec, badReq)
	assertProblemCode(t, badRec, http.StatusBadRequest, "COMMAND_REQUEST_INVALID")
}

func TestGatewayAutoCommandForwardsCandidateCitationOnlyForNonRollback(t *testing.T) {
	fixture := newCommandGatewayFixture(t)
	now := fixture.handler.now().UTC()
	snapshot, err := ownershipregistry.Parse(readRepositoryFile(t, "contracts", "ownership", "route-ownership.v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler.routeManager = ownershipregistry.NewManager(snapshot, ownershipregistry.NewMemoryAuditSink(), func() time.Time { return now })

	var mvCalls atomic.Int32
	fixture.handler.intelligence = &intelligenceController{
		mvBaseURL: "https://mv-service:19096",
		ownerHTTPClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			mvCalls.Add(1)
			return jsonHTTPResponse(http.StatusCreated, `{}`), nil
		})},
	}
	fixture.handler.command.httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method == http.MethodPost && req.URL.Path == internalCommandsPath {
			return jsonHTTPResponse(http.StatusAccepted, `{"schemaVersion":1,"commandId":"`+fixture.commandID+`","tenantId":"`+fixture.tenantID+`","siteId":"`+fixture.siteID+`","deviceId":"`+fixture.deviceID+`","pointId":"`+fixture.commandPointID+`","capability":"SET_CHILLED_WATER_TEMPERATURE_SETPOINT","capabilityRevision":"capability:set-chilled-water-temperature-setpoint:v1","status":"QUEUED","risk":"LOW","approvalPolicy":"NONE","approvalCount":0,"requiredApprovalCount":0,"parameters":{"setpointC":8},"deviceCommandSequence":1,"version":1,"snapshotRevision":1,"transitions":[{"toStatus":"QUEUED","reason":"SUBMITTED","actorType":"WORKLOAD","occurredAt":"2026-07-26T15:00:00Z","version":1}],"createdAt":"2026-07-26T15:00:00Z","updatedAt":"2026-07-26T15:00:00Z"}`), nil
		}
		return jsonHTTPResponse(http.StatusNotFound, `{}`), nil
	})}

	grant, err := commandauth.SignGrant(fixture.iamSigner, commandauth.GrantClaims{
		Issuer: "spiffe://hvac.local/iam-service", Presenter: "spiffe://hvac.local/platform-gateway",
		Audience: "command-service", GrantID: "grant-auto-mv-1", Purpose: commandmodel.AuthorizationCommandSubmit,
		PrincipalID: fixture.principalID, TenantID: fixture.tenantID, SiteID: fixture.siteID, DeviceID: fixture.deviceID,
		Capability: commandmodel.CapabilitySetChilledWaterTemperatureSetpoint, MaximumRisk: commandmodel.RiskLow,
		CapabilityRevision: "capability:set-chilled-water-temperature-setpoint:v1", PolicyRevision: "command-policy-1",
		IssuedAt: now.Unix(), ExpiresAt: now.Add(25 * time.Second).Unix(), TokenID: "tok-auto-mv-1",
		WorkloadSPIFFE: defaultOptimizationWorkloadID, LeaseID: "01990000-8800-7000-8000-000000000011", ArmedBy: fixture.principalID,
	})
	if err != nil {
		t.Fatal(err)
	}

	normal := `{"tenantId":"` + fixture.tenantID + `","deviceId":"` + fixture.deviceID + `","pointId":"` + fixture.commandPointID + `","capability":"SET_CHILLED_WATER_TEMPERATURE_SETPOINT","parameters":{"setpointC":8.0},"verificationPointKey":"chilled_water_supply_temp_sp","idempotencyKey":"auto-opt:rec-mv-1","currentState":{"evaluationAvailability":"AVAILABLE","presence":"ONLINE","readiness":"CURRENT","quality":"GOOD","businessRevision":1,"currentValue":7.0,"observedAt":"2026-07-26T14:58:00Z"},"commandGrant":"` + grant + `","candidateCitation":{"source":"AUTO_CONTROL","referenceId":"rec-mv-1","name":"自动优化供水温度 7.0 → 8.0 °C","kind":"SETPOINT_RESET"}}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/sites/"+fixture.siteID+"/optimization/auto-commands", strings.NewReader(normal))
	req.Header.Set("Content-Type", "application/json")
	req.TLS = verifiedWorkloadTLSState(t, defaultOptimizationWorkloadID)
	rec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted || mvCalls.Load() != 1 {
		t.Fatalf("normal auto-command status=%d mvCalls=%d body=%s", rec.Code, mvCalls.Load(), rec.Body.String())
	}

	rollback := `{"tenantId":"` + fixture.tenantID + `","deviceId":"` + fixture.deviceID + `","pointId":"` + fixture.commandPointID + `","capability":"SET_CHILLED_WATER_TEMPERATURE_SETPOINT","parameters":{"setpointC":7.0},"verificationPointKey":"chilled_water_supply_temp_sp","idempotencyKey":"auto-rollback:mon-1","isRollback":true,"currentState":{"evaluationAvailability":"AVAILABLE","presence":"ONLINE","readiness":"CURRENT","quality":"GOOD","businessRevision":1,"currentValue":8.0,"observedAt":"2026-07-26T14:58:00Z"},"commandGrant":"` + grant + `","candidateCitation":{"source":"AUTO_CONTROL","referenceId":"rec-mv-1","name":"rollback","kind":"SETPOINT_RESET"}}`
	rbReq := httptest.NewRequest(http.MethodPost, "/api/v1/sites/"+fixture.siteID+"/optimization/auto-commands", strings.NewReader(rollback))
	rbReq.Header.Set("Content-Type", "application/json")
	rbReq.TLS = verifiedWorkloadTLSState(t, defaultOptimizationWorkloadID)
	rbRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(rbRec, rbReq)
	if rbRec.Code != http.StatusAccepted || mvCalls.Load() != 1 {
		t.Fatalf("rollback auto-command forwarded citation unexpectedly: status=%d mvCalls=%d body=%s", rbRec.Code, mvCalls.Load(), rbRec.Body.String())
	}
}
