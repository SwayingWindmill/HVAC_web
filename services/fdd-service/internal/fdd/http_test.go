package fdd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/intelligencemodel"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

// newTestHandler serves the Gateway's requests: send builds one presented by the Gateway with its context.
func newTestHandler(t *testing.T, store Store, evidence EvidenceSource, now time.Time) (http.Handler, func(method, path string, body []byte, action string) *http.Request) {
	t.Helper()
	fixture := newAuthFixture(t, now)
	handler, err := NewHTTPHandler(newTestService(t, store, evidence, func() time.Time { return now }), fixture.config())
	if err != nil {
		t.Fatal(err)
	}
	input := validEvaluation()
	send := func(method, path string, body []byte, action string) *http.Request {
		request := presentedBy(httptest.NewRequest(method, path, bytes.NewReader(body)), testGatewaySPIFFE)
		request.Header.Set(ContextHeader, fixture.context(t, testGatewaySPIFFE, action, input.TenantID, input.SiteID))
		return request
	}
	return handler, send
}

// An operator's evaluation names the loop; FDD diagnoses it now under the rule in effect.
func TestEvaluateHTTPDiagnosesTheLoopNowUnderTheRuleInEffect(t *testing.T) {
	store := newStore()
	input := validEvaluation()
	evidence := &loopEvidence{samples: validSamples(input)}
	handler, send := newTestHandler(t, store, evidence, input.At)
	body, err := json.Marshal(map[string]string{"tenantId": input.TenantID, "siteId": input.SiteID, "assetId": input.AssetID, "deviceId": input.DeviceID})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, send(http.MethodPost, "/v1/fdd/evaluate/low-delta-t", body, WriteAction))

	if response.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var result EvaluationResult
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || !reflect.DeepEqual(result.Rule, testRule) {
		t.Fatalf("result=%s err=%v", response.Body.String(), err)
	}
	if evidence.query.LoopDeviceID != input.DeviceID || !evidence.query.To.Equal(input.At) || len(store.findings) != 1 {
		t.Fatalf("evidence query=%#v findings=%#v", evidence.query, store.findings)
	}
}

// The caller cannot bring its own threshold, window or evidence.
func TestEvaluateHTTPRejectsACallerThreshold(t *testing.T) {
	store := newStore()
	input := validEvaluation()
	evidence := &loopEvidence{samples: validSamples(input)}
	handler, send := newTestHandler(t, store, evidence, input.At)
	body := []byte(`{
		"tenantId":"01990000-3000-7000-8000-000000000001",
		"siteId":"01990000-5000-7000-8000-000000000001",
		"assetId":"01990000-6000-7000-8000-000000000001",
		"deviceId":"01990000-6100-7000-8000-000000000001",
		"minimumDeltaTC":1
	}`)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, send(http.MethodPost, "/v1/fdd/evaluate/low-delta-t", body, WriteAction))

	if response.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if evidence.query.LoopDeviceID != "" || len(store.findings) != 0 {
		t.Fatalf("a caller threshold reached evaluation: query=%#v findings=%#v", evidence.query, store.findings)
	}
}

func TestTheRuleInEffectIsReadable(t *testing.T) {
	input := validEvaluation()
	read := func(store Store) *httptest.ResponseRecorder {
		handler, send := newTestHandler(t, store, &loopEvidence{}, input.At)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, send(http.MethodGet, "/v1/sites/"+input.SiteID+"/fdd/rules/low-delta-t", nil, ReadAction))
		return response
	}
	response := read(newStore())
	var rule RuleRevision
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rule) != nil || !reflect.DeepEqual(rule, testRule) {
		t.Fatalf("rule=%d %s", response.Code, response.Body.String())
	}
	if missing := read(&memoryStore{}); missing.Code != http.StatusNotFound {
		t.Fatalf("without a rule=%d", missing.Code)
	}
}

func TestEvaluateMeterImbalanceHTTPDefaultAndExplicitWindow(t *testing.T) {
	store := newStore()
	input := validEvaluation()
	h0 := input.At.Add(-3 * time.Hour)
	evidence := &meterBalanceEvidence{
		hours: []MeterBalanceHour{
			makeBalanceHour(h0, 100, 80),
			makeBalanceHour(h0.Add(time.Hour), 100, 80),
		},
	}
	handler, send := newTestHandler(t, store, evidence, input.At)

	body, err := json.Marshal(map[string]string{
		"tenantId": input.TenantID,
		"siteId":   input.SiteID,
	})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, send(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", body, WriteAction))
	if response.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var result MeterImbalanceResult
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode result: %v body=%s", err, response.Body.String())
	}
	if result.Status != "FINDING" || result.ImbalanceStatus != "UNMETERED_GAP" || result.AffectedHours != 2 || result.Finding == nil {
		t.Fatalf("unexpected meter imbalance result=%#v", result)
	}
	if !evidence.lastFrom.Equal(input.At.Add(-24*time.Hour)) || !evidence.lastTo.Equal(input.At) {
		t.Fatalf("default trailing window got [%s, %s), want [%s, %s)", evidence.lastFrom, evidence.lastTo, input.At.Add(-24*time.Hour), input.At)
	}
	if len(store.findings) != 1 {
		t.Fatalf("expected 1 persisted finding, got %d", len(store.findings))
	}

	explicitFrom := input.At.Add(-6 * time.Hour)
	explicitTo := input.At.Add(-time.Hour)
	explicitBody, err := json.Marshal(map[string]any{
		"tenantId": input.TenantID,
		"siteId":   input.SiteID,
		"fromUtc":  explicitFrom,
		"toUtc":    explicitTo,
	})
	if err != nil {
		t.Fatal(err)
	}
	explicitResp := httptest.NewRecorder()
	handler.ServeHTTP(explicitResp, send(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", explicitBody, WriteAction))
	if explicitResp.Code != http.StatusCreated {
		t.Fatalf("explicit status=%d body=%s", explicitResp.Code, explicitResp.Body.String())
	}
	if !evidence.lastFrom.Equal(explicitFrom) || !evidence.lastTo.Equal(explicitTo) {
		t.Fatalf("explicit window got [%s, %s), want [%s, %s)", evidence.lastFrom, evidence.lastTo, explicitFrom, explicitTo)
	}
}

func TestEvaluateMeterImbalanceHTTPValidationAndScopeGuards(t *testing.T) {
	store := newStore()
	input := validEvaluation()
	evidence := &meterBalanceEvidence{}
	handler, send := newTestHandler(t, store, evidence, input.At)

	unknownField := []byte(`{"tenantId":"01990000-3000-7000-8000-000000000001","siteId":"01990000-5000-7000-8000-000000000001","maxImbalanceRatio":0.01}`)
	if resp := serve(handler, send(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", unknownField, WriteAction)); resp.Code != http.StatusBadRequest {
		t.Fatalf("unknown field status=%d, want 400", resp.Code)
	}

	badWindow, _ := json.Marshal(map[string]any{
		"tenantId": input.TenantID,
		"siteId":   input.SiteID,
		"fromUtc":  input.At,
		"toUtc":    input.At.Add(-time.Hour),
	})
	if resp := serve(handler, send(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", badWindow, WriteAction)); resp.Code != http.StatusBadRequest {
		t.Fatalf("inverted window status=%d, want 400", resp.Code)
	}

	otherSite, _ := json.Marshal(map[string]string{
		"tenantId": input.TenantID,
		"siteId":   "01990000-5000-7000-8000-0000000000ff",
	})
	if resp := serve(handler, send(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", otherSite, WriteAction)); resp.Code != http.StatusForbidden {
		t.Fatalf("cross-site status=%d, want 403", resp.Code)
	}
	if evidence.queryCalled != 0 || len(store.findings) != 0 {
		t.Fatalf("rejected requests should not query evidence or write findings: calls=%d findings=%d", evidence.queryCalled, len(store.findings))
	}
}

type failingHTTPStore struct {
	*memoryStore
	ruleErr       error
	listErr       error
	latestCommErr error
}

func (s *failingHTTPStore) CurrentRule(ctx context.Context, tenantID, siteID string, at time.Time) (RuleRevision, error) {
	if s.ruleErr != nil {
		return RuleRevision{}, s.ruleErr
	}
	return s.memoryStore.CurrentRule(ctx, tenantID, siteID, at)
}

func (s *failingHTTPStore) ListFindings(ctx context.Context, tenantID, siteID string, filter FindingFilter) ([]intelligencemodel.FDDFinding, error) {
	if s.listErr != nil {
		return nil, s.listErr
	}
	return s.memoryStore.ListFindings(ctx, tenantID, siteID, filter)
}

func (s *failingHTTPStore) InsertCommissioningInspection(context.Context, CommissioningInspection) error {
	return nil
}

func (s *failingHTTPStore) LatestCommissioningInspection(context.Context, string, string) (CommissioningInspection, bool, error) {
	if s.latestCommErr != nil {
		return CommissioningInspection{}, false, s.latestCommErr
	}
	return CommissioningInspection{}, false, nil
}

type failingHTTPEvidence struct {
	err error
}

func (e failingHTTPEvidence) WindowSamples(context.Context, WindowQuery) ([]Sample, error) {
	return nil, e.err
}

func (e failingHTTPEvidence) MeterBalanceHours(context.Context, string, string, time.Time, time.Time) ([]MeterBalanceHour, error) {
	return nil, e.err
}

func TestHTTPHandlerLogsFailuresAndSkipsNotFound(t *testing.T) {
	var logBuf bytes.Buffer
	prevLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	defer slog.SetDefault(prevLogger)

	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	input := validEvaluation()
	boom := errors.New("boom-evidence")

	readLogs := func() []map[string]any {
		t.Helper()
		var entries []map[string]any
		for _, line := range bytes.Split(bytes.TrimSpace(logBuf.Bytes()), []byte("\n")) {
			if len(line) == 0 {
				continue
			}
			var entry map[string]any
			if err := json.Unmarshal(line, &entry); err != nil {
				t.Fatalf("decode slog entry %q: %v", string(line), err)
			}
			entries = append(entries, entry)
		}
		logBuf.Reset()
		return entries
	}

	assertSingleWarn := func(name, wantMsg, wantSiteID string) {
		t.Helper()
		entries := readLogs()
		if len(entries) != 1 {
			t.Fatalf("%s: got %d warn log entries, want 1: %+v", name, len(entries), entries)
		}
		if entries[0]["msg"] != wantMsg || entries[0]["site_id"] != wantSiteID || entries[0]["level"] != "WARN" || entries[0]["error"] == "" {
			t.Fatalf("%s: unexpected warn log entry: %+v", name, entries[0])
		}
	}

	// Normal ErrRuleNotFound and ErrCommissioningInspectionNotFound must not emit warn logs.
	noRuleStore := &failingHTTPStore{memoryStore: &memoryStore{topology: testTopology()}}
	twin := songyaxuanCommissioningTwin()
	loader, err := planttwin.NewStaticLoader(twin)
	if err != nil {
		t.Fatal(err)
	}
	fixture := newAuthFixture(t, now)
	newHandler := func(store Store, evidence EvidenceSource) http.Handler {
		svc, svcErr := NewService(store, loader, evidence, func() time.Time { return now })
		if svcErr != nil {
			t.Fatal(svcErr)
		}
		h, hErr := NewHTTPHandler(svc, fixture.config())
		if hErr != nil {
			t.Fatal(hErr)
		}
		return h
	}
	reqFor := func(method, path string, body []byte, action, tenantID, siteID string) *http.Request {
		req := presentedBy(httptest.NewRequest(method, path, bytes.NewReader(body)), testGatewaySPIFFE)
		req.Header.Set(ContextHeader, fixture.context(t, testGatewaySPIFFE, action, tenantID, siteID))
		return req
	}

	notFoundHandler := newHandler(noRuleStore, failingHTTPEvidence{err: boom})
	if resp := serve(notFoundHandler, reqFor(http.MethodGet, "/v1/sites/"+input.SiteID+"/fdd/rules/low-delta-t", nil, ReadAction, input.TenantID, input.SiteID)); resp.Code != http.StatusNotFound {
		t.Fatalf("current rule missing status=%d, want 404", resp.Code)
	}
	if resp := serve(notFoundHandler, reqFor(http.MethodGet, "/v1/sites/"+songyaxuanSite+"/commissioning/latest", nil, ReadAction, songyaxuanTenant, songyaxuanSite)); resp.Code != http.StatusNotFound {
		t.Fatalf("latest commissioning missing status=%d, want 404", resp.Code)
	}
	evalBody, _ := json.Marshal(map[string]string{"tenantId": input.TenantID, "siteId": input.SiteID, "assetId": input.AssetID, "deviceId": input.DeviceID})
	if resp := serve(notFoundHandler, reqFor(http.MethodPost, "/v1/fdd/evaluate/low-delta-t", evalBody, WriteAction, input.TenantID, input.SiteID)); resp.Code != http.StatusConflict {
		t.Fatalf("evaluate low-delta-t missing rule status=%d, want 409", resp.Code)
	}
	if entries := readLogs(); len(entries) != 0 {
		t.Fatalf("expected no warn logs on ErrRuleNotFound/ErrCommissioningInspectionNotFound, got %+v", entries)
	}

	// Failure paths emit structured WARN logs with event name, site_id, and error.
	failStore := &failingHTTPStore{
		memoryStore:   newStore(),
		listErr:       errors.New("boom-list"),
		latestCommErr: errors.New("boom-latest"),
	}
	failHandler := newHandler(failStore, failingHTTPEvidence{err: boom})

	if resp := serve(failHandler, reqFor(http.MethodPost, "/v1/fdd/evaluate/low-delta-t", evalBody, WriteAction, input.TenantID, input.SiteID)); resp.Code != http.StatusUnprocessableEntity {
		t.Fatalf("low-delta-t status=%d, want 422", resp.Code)
	}
	assertSingleWarn("low-delta-t", "fdd_evaluate_low_delta_t_failed", input.SiteID)

	meterBody, _ := json.Marshal(map[string]string{"tenantId": input.TenantID, "siteId": input.SiteID})
	if resp := serve(failHandler, reqFor(http.MethodPost, "/v1/fdd/evaluate/meter-imbalance", meterBody, WriteAction, input.TenantID, input.SiteID)); resp.Code != http.StatusUnprocessableEntity {
		t.Fatalf("meter-imbalance status=%d, want 422", resp.Code)
	}
	assertSingleWarn("meter-imbalance", "fdd_evaluate_meter_imbalance_failed", input.SiteID)

	bypassBody, _ := json.Marshal(map[string]string{"tenantId": songyaxuanTenant, "siteId": songyaxuanSite, "assetId": "not-a-uuid"})
	if resp := serve(failHandler, reqFor(http.MethodPost, "/v1/fdd/evaluate/bypass-mixing", bypassBody, WriteAction, songyaxuanTenant, songyaxuanSite)); resp.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bypass-mixing status=%d, want 422", resp.Code)
	}
	assertSingleWarn("bypass-mixing", "fdd_evaluate_bypass_mixing_failed", songyaxuanSite)

	failStore.ruleErr = errors.New("boom-rule")
	if resp := serve(failHandler, reqFor(http.MethodGet, "/v1/sites/"+input.SiteID+"/fdd/rules/low-delta-t", nil, ReadAction, input.TenantID, input.SiteID)); resp.Code != http.StatusBadGateway {
		t.Fatalf("current-rule status=%d, want 502", resp.Code)
	}
	assertSingleWarn("current-rule", "fdd_current_rule_failed", input.SiteID)

	if resp := serve(failHandler, reqFor(http.MethodGet, "/v1/sites/"+input.SiteID+"/fdd/findings", nil, ReadAction, input.TenantID, input.SiteID)); resp.Code != http.StatusBadGateway {
		t.Fatalf("list-findings status=%d, want 502", resp.Code)
	}
	assertSingleWarn("list-findings", "fdd_list_findings_failed", input.SiteID)

	if resp := serve(failHandler, reqFor(http.MethodPost, "/v1/sites/"+songyaxuanSite+"/commissioning/inspect", []byte(`{}`), WriteAction, songyaxuanTenant, songyaxuanSite)); resp.Code != http.StatusUnprocessableEntity {
		t.Fatalf("inspect-commissioning status=%d, want 422", resp.Code)
	}
	assertSingleWarn("inspect-commissioning", "commissioning_inspect_failed", songyaxuanSite)

	if resp := serve(failHandler, reqFor(http.MethodGet, "/v1/sites/"+songyaxuanSite+"/commissioning/latest", nil, ReadAction, songyaxuanTenant, songyaxuanSite)); resp.Code != http.StatusBadGateway {
		t.Fatalf("latest-commissioning status=%d, want 502", resp.Code)
	}
	assertSingleWarn("latest-commissioning", "commissioning_latest_failed", songyaxuanSite)
}
