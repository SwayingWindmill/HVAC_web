package gateway

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/ownershipregistry"
)

func TestDemandShavingRoutesMatchAndRejectWrongMethods(t *testing.T) {
	siteID := "01990000-5000-7000-8000-000000000001"
	latestPath := "/api/v1/sites/" + siteID + "/optimization/demand-shaving/latest"
	evalPath := "/api/v1/sites/" + siteID + "/optimization/demand-shaving/evaluate"

	rGet, ok := matchPublicIntelligenceRoute(http.MethodGet, latestPath)
	if !ok || rGet.owner != ownershipregistry.OwnerOptimization || rGet.siteID != siteID || rGet.target != "optimization-demand-latest" {
		t.Fatalf("GET latest route = %+v ok=%v", rGet, ok)
	}
	rPost, ok := matchPublicIntelligenceRoute(http.MethodPost, evalPath)
	if !ok || rPost.owner != ownershipregistry.OwnerOptimization || rPost.siteID != siteID || rPost.target != "optimization-demand-evaluate" {
		t.Fatalf("POST evaluate route = %+v ok=%v", rPost, ok)
	}
	if _, ok := matchPublicIntelligenceRoute(http.MethodPost, latestPath); ok {
		t.Fatal("POST must not match latest route")
	}
	if _, ok := matchPublicIntelligenceRoute(http.MethodGet, evalPath); ok {
		t.Fatal("GET must not match evaluate route")
	}
}

func TestDemandShavingGatewayAuthCSRFAndForwarding(t *testing.T) {
	fixture := newOperationsGatewayFixture(t, 30)
	controller := fixture.handler.(*handler)
	snapshot, err := ownershipregistry.Parse(readRepositoryFile(t, "contracts", "ownership", "route-ownership.v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	controller.routeManager = ownershipregistry.NewManager(snapshot, ownershipregistry.NewMemoryAuditSink(), func() time.Time { return fixture.now })
	controller.intelligence.ownerHTTPClient = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			fixture.lastOwner.Store(req)
			return jsonHTTPResponse(http.StatusOK, `{"tenantId":"`+fixture.tenantID+`","siteId":"`+fixture.siteID+`","status":"DISABLED"}`), nil
		}),
	}

	latestPath := "/api/v1/sites/" + fixture.siteID + "/optimization/demand-shaving/latest"
	evalPath := "/api/v1/sites/" + fixture.siteID + "/optimization/demand-shaving/evaluate"

	getReq := httptest.NewRequest(http.MethodGet, latestPath, nil)
	fixture.authenticate(getReq, false)
	getRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET demand-shaving/latest status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	requireOwnerContext(t, fixture, "X-Optimization-Context", "optimization-service", optimizationReadAction)

	noCSRF := httptest.NewRequest(http.MethodPost, evalPath, nil)
	fixture.authenticate(noCSRF, false)
	noCSRFRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(noCSRFRec, noCSRF)
	assertProblemCode(t, noCSRFRec, http.StatusForbidden, "CSRF_INVALID")

	evalReq := httptest.NewRequest(http.MethodPost, evalPath, nil)
	fixture.authenticate(evalReq, true)
	evalRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(evalRec, evalReq)
	if evalRec.Code != http.StatusOK {
		t.Fatalf("POST demand-shaving/evaluate status=%d body=%s", evalRec.Code, evalRec.Body.String())
	}
	requireOwnerContext(t, fixture, "X-Optimization-Context", "optimization-service", optimizationWriteAction)

	fixture.lastOwner.Store(nil)
	fixture.denySite.Store(true)
	deniedReq := httptest.NewRequest(http.MethodPost, evalPath, nil)
	fixture.authenticate(deniedReq, true)
	deniedRec := httptest.NewRecorder()
	fixture.handler.ServeHTTP(deniedRec, deniedReq)
	assertProblemCode(t, deniedRec, http.StatusNotFound, "RESOURCE_NOT_FOUND")
	if fixture.lastOwner.Load() != nil {
		t.Fatal("upstream must not be called when site read is denied")
	}
}
