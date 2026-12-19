package mv

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryDispatchStore struct {
	mu      sync.Mutex
	rows    map[string]CandidateDispatch
	pending []string
}

func newMemoryDispatchStore() *memoryDispatchStore {
	return &memoryDispatchStore{rows: make(map[string]CandidateDispatch)}
}

func dispatchMapKey(tenantID, siteID, commandID string) string {
	return tenantID + "/" + siteID + "/" + commandID
}

func (s *memoryDispatchStore) InsertCandidateDispatch(_ context.Context, d CandidateDispatch) (CandidateDispatch, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := dispatchMapKey(d.TenantID, d.SiteID, d.CommandIntentID)
	if existing, ok := s.rows[key]; ok {
		return existing, false, nil
	}
	s.rows[key] = d
	if d.AdoptionStatus == AdoptionStatusPendingCommand {
		s.pending = append(s.pending, key)
	}
	return d, true, nil
}

func (s *memoryDispatchStore) PendingCandidateDispatches(_ context.Context, limit int) ([]CandidateDispatch, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CandidateDispatch, 0)
	for _, key := range s.pending {
		row := s.rows[key]
		if row.AdoptionStatus != AdoptionStatusPendingCommand {
			continue
		}
		out = append(out, row)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (s *memoryDispatchStore) UpdateCandidateDispatch(_ context.Context, d CandidateDispatch) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := dispatchMapKey(d.TenantID, d.SiteID, d.CommandIntentID)
	if _, ok := s.rows[key]; !ok {
		return errors.New("dispatch not found")
	}
	s.rows[key] = d
	return nil
}

func (s *memoryDispatchStore) get(tenantID, siteID, commandID string) (CandidateDispatch, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.rows[dispatchMapKey(tenantID, siteID, commandID)]
	return d, ok
}

type stubCommandStatusSource struct {
	mu       sync.Mutex
	outcomes map[string]CommandOutcome
	errs     map[string]error
}

func (s *stubCommandStatusSource) CommandOutcome(_ context.Context, _, _, commandID string) (CommandOutcome, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err, ok := s.errs[commandID]; ok {
		return CommandOutcome{}, err
	}
	if outcome, ok := s.outcomes[commandID]; ok {
		return outcome, nil
	}
	return CommandOutcome{CommandID: commandID, Status: "QUEUED", Settled: false}, nil
}

func newAdoptionTestService(t *testing.T, store Store, dispatches CandidateDispatchStore, commands CommandStatusSource, now time.Time) *Service {
	t.Helper()
	var seqMu sync.Mutex
	seq := 0
	service, err := NewService(store, plantHistory{changedAt: now.Add(-24 * time.Hour), factor: 0.9}, shanghaiClock{}, flatRate(0.8),
		func() time.Time { return now },
		func(time.Time) (string, error) {
			seqMu.Lock()
			defer seqMu.Unlock()
			seq++
			return fmt.Sprintf("01990000-7000-7000-8000-%012d", seq), nil
		})
	if err != nil {
		t.Fatal(err)
	}
	return service.WithCandidateDispatchStore(dispatches).WithCommandStatusSource(commands)
}

func cmdUUID(n int) string {
	return fmt.Sprintf("22990000-7000-4000-8000-%012d", n)
}

func TestCandidateDispatchEndpointIsIdempotentAndContextScoped(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	dispatches := newMemoryDispatchStore()
	service := newAdoptionTestService(t, newMemoryStore(), dispatches, &stubCommandStatusSource{}, now)
	handler := newTestHandler(t, service)

	path := "/v1/sites/" + testSite + "/savings/candidate-dispatches"
	body := `{"commandIntentId":"` + cmdUUID(1) + `","candidateSource":"SUPPLY_SETPOINT","candidateRef":"rec-1","measureName":"供水温度 7 → 8 °C","measureKind":"SETPOINT_RESET","description":"优化建议","evidence":"优化建议"}`

	status, created := call(t, handler, http.MethodPost, path, body)
	if status != http.StatusCreated || created["adoptionStatus"] != string(AdoptionStatusPendingCommand) {
		t.Fatalf("first register = %d %v", status, created)
	}

	status, duplicate := call(t, handler, http.MethodPost, path, body)
	if status != http.StatusOK || duplicate["commandIntentId"] != cmdUUID(1) {
		t.Fatalf("duplicate register = %d %v", status, duplicate)
	}

	// Read-only context must be rejected.
	readReq := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	uri, _ := url.Parse(testGatewaySPIFFE)
	readReq.TLS = &tls.ConnectionState{PeerCertificates: []*x509.Certificate{{URIs: []*url.URL{uri}}}}
	readReq.Header.Set(ContextHeader, signContext(t, testGatewaySPIFFE, Audience, ReadAction, testTenant, testSite, testActor))
	if denied, _ := serve(handler, readReq); denied != http.StatusForbidden {
		t.Fatalf("read context allowed write = %d", denied)
	}

	// Invalid source must be rejected with 400.
	bad := `{"commandIntentId":"` + cmdUUID(2) + `","candidateSource":"MAGIC","candidateRef":"r","measureName":"x","measureKind":"OTHER"}`
	if badStatus, _ := call(t, handler, http.MethodPost, path, bad); badStatus != http.StatusBadRequest {
		t.Fatalf("bad source = %d, want 400", badStatus)
	}
}

func TestReconcileCandidateDispatchesOrderingJoinFailureAndUnknownDeferral(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	t1 := now.Add(-6 * time.Hour)
	t2 := now.Add(-4 * time.Hour)
	t3 := now.Add(-2 * time.Hour)

	store := newMemoryStore()
	dispatches := newMemoryDispatchStore()
	commands := &stubCommandStatusSource{
		outcomes: map[string]CommandOutcome{
			cmdUUID(1): {CommandID: cmdUUID(1), Status: "SUCCEEDED", ExecutedAt: &t2, Settled: true},
			cmdUUID(2): {CommandID: cmdUUID(2), Status: "SUCCEEDED", ExecutedAt: &t1, Settled: true},
			cmdUUID(3): {CommandID: cmdUUID(3), Status: "FAILED", Settled: true},
			cmdUUID(4): {CommandID: cmdUUID(4), Status: "OUTCOME_UNKNOWN", Settled: false},
			cmdUUID(5): {CommandID: cmdUUID(5), Status: "QUEUED", Settled: false},
			cmdUUID(6): {CommandID: cmdUUID(6), Status: "SUCCEEDED", ExecutedAt: &t3, Settled: true},
		},
	}
	service := newAdoptionTestService(t, store, dispatches, commands, now)

	registerDispatch := func(id int, source CandidateSource, name string, boundary *string) {
		t.Helper()
		if _, _, err := service.RegisterCandidateDispatch(t.Context(), CandidateDispatchInput{
			TenantID: testTenant, SiteID: testSite, CommandIntentID: cmdUUID(id),
			CandidateSource: source, CandidateRef: fmt.Sprintf("ref-%d", id),
			MeasureName: name, MeasureKind: KindSetpointReset, Evidence: "auto", BoundaryDeviceID: boundary, ActorID: testActor,
		}); err != nil {
			t.Fatal(err)
		}
	}

	// cmd 1 executed later (t2), cmd 2 executed earlier (t1) -> cmd 2 MUST create the plant measure and cmd 1 MUST join it.
	registerDispatch(1, CandidateSourceSupplySetpoint, "较晚调温", nil)
	registerDispatch(2, CandidateSourceAutoControl, "较早调温", nil)
	registerDispatch(3, CandidateSourceStagingStop, "失败停机", nil)
	registerDispatch(4, CandidateSourceSupplySetpoint, "未知结果", nil)
	registerDispatch(5, CandidateSourceSupplySetpoint, "排队中", nil)
	// cmd 6 targets a sub-meter while the plant measure is active -> still joins the plant measure (ADR 0021).
	dev := testDevice
	registerDispatch(6, CandidateSourceAuxiliaryTarget, "水泵降频", &dev)

	summary, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Checked != 6 || summary.Adopted != 1 || summary.Joined != 2 || summary.Failed != 1 || summary.Deferred != 2 {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	measures, _ := store.Measures(t.Context(), testTenant, testSite)
	if len(measures) != 1 || measures[0].EvidenceCommandID == nil || *measures[0].EvidenceCommandID != cmdUUID(2) {
		t.Fatalf("expected single measure from earliest command %s, got %+v", cmdUUID(2), measures)
	}
	plantMeasureID := measures[0].ID

	d2, _ := dispatches.get(testTenant, testSite, cmdUUID(2))
	if d2.AdoptionStatus != AdoptionStatusAdopted || d2.AdoptedMeasureID == nil || *d2.AdoptedMeasureID != plantMeasureID {
		t.Fatalf("cmd 2 unexpected state: %+v", d2)
	}
	for _, joinedID := range []string{cmdUUID(1), cmdUUID(6)} {
		row, _ := dispatches.get(testTenant, testSite, joinedID)
		if row.AdoptionStatus != AdoptionStatusJoinedActiveMeasure || row.AdoptedMeasureID == nil || *row.AdoptedMeasureID != plantMeasureID {
			t.Fatalf("command %s expected JOINED_ACTIVE_MEASURE %s, got %+v", joinedID, plantMeasureID, row)
		}
	}
	d3, _ := dispatches.get(testTenant, testSite, cmdUUID(3))
	if d3.AdoptionStatus != AdoptionStatusCommandFailed || d3.FailureReason == nil || *d3.FailureReason != "FAILED" {
		t.Fatalf("cmd 3 unexpected state: %+v", d3)
	}
	for _, pendingID := range []string{cmdUUID(4), cmdUUID(5)} {
		row, _ := dispatches.get(testTenant, testSite, pendingID)
		if row.AdoptionStatus != AdoptionStatusPendingCommand {
			t.Fatalf("command %s should stay PENDING_COMMAND, got %+v", pendingID, row)
		}
	}

	// Second reconciliation pass is idempotent: only the 2 deferred dispatches remain.
	summary2, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if summary2.Checked != 2 || summary2.Adopted != 0 || summary2.Joined != 0 || summary2.Failed != 0 || summary2.Deferred != 2 {
		t.Fatalf("unexpected second summary: %+v", summary2)
	}
}

func TestReconcileCandidateDispatchesRetriesPartialPlannedMeasure(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	execAt := now.Add(-2 * time.Hour)
	store := newMemoryStore()
	dispatches := newMemoryDispatchStore()
	cmdID := cmdUUID(9)
	commands := &stubCommandStatusSource{
		outcomes: map[string]CommandOutcome{
			cmdID: {CommandID: cmdID, Status: "SUCCEEDED", ExecutedAt: &execAt, Settled: true},
		},
	}
	service := newAdoptionTestService(t, store, dispatches, commands, now)

	// Simulate an earlier tick where Register succeeded and Implement failed transiently.
	planned, err := service.Register(t.Context(), MeasureInput{
		TenantID: testTenant, SiteID: testSite, Name: "中断重试措施", Kind: KindSetpointReset,
		PlannedAt: execAt, Evidence: "auto", EvidenceCommandID: &cmdID, Actor: testActor,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := service.RegisterCandidateDispatch(t.Context(), CandidateDispatchInput{
		TenantID: testTenant, SiteID: testSite, CommandIntentID: cmdID,
		CandidateSource: CandidateSourceSupplySetpoint, CandidateRef: "rec-9",
		MeasureName: "中断重试措施", MeasureKind: KindSetpointReset, ActorID: testActor,
	}); err != nil {
		t.Fatal(err)
	}

	summary, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Adopted != 1 {
		t.Fatalf("expected planned measure to be implemented and adopted, got %+v", summary)
	}
	updated, err := store.Measure(t.Context(), testTenant, testSite, planned.ID)
	if err != nil || updated.Status != StatusImplemented || updated.Baseline == nil {
		t.Fatalf("measure was not implemented: %+v err=%v", updated, err)
	}
}

func TestReconcileFiftyCandidateDispatchesUnderFortyMilliseconds(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	store := newMemoryStore()
	dispatches := newMemoryDispatchStore()
	outcomes := make(map[string]CommandOutcome, 50)
	for i := 1; i <= 50; i++ {
		at := now.Add(-time.Duration(60-i) * time.Minute)
		id := cmdUUID(100 + i)
		outcomes[id] = CommandOutcome{CommandID: id, Status: "SUCCEEDED", ExecutedAt: &at, Settled: true}
	}
	service := newAdoptionTestService(t, store, dispatches, &stubCommandStatusSource{outcomes: outcomes}, now)
	for i := 1; i <= 50; i++ {
		id := cmdUUID(100 + i)
		if _, _, err := service.RegisterCandidateDispatch(t.Context(), CandidateDispatchInput{
			TenantID: testTenant, SiteID: testSite, CommandIntentID: id,
			CandidateSource: CandidateSourceAutoControl, CandidateRef: fmt.Sprintf("rec-%d", i),
			MeasureName: fmt.Sprintf("优化调整 %d", i), MeasureKind: KindSetpointReset, ActorID: testActor,
		}); err != nil {
			t.Fatal(err)
		}
	}

	started := time.Now()
	summary, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	elapsed := time.Since(started)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Checked != 50 || summary.Adopted != 1 || summary.Joined != 49 {
		t.Fatalf("unexpected 50-dispatch summary: %+v", summary)
	}
	if elapsed >= 40*time.Millisecond {
		t.Fatalf("50-dispatch reconciliation took %v, want < 40ms", elapsed)
	}
	t.Logf("50-dispatch reconciliation completed in %v", elapsed)
}

type racyMeasureStore struct {
	*memoryStore
	measuresCalls int
}

func (s *racyMeasureStore) Measures(ctx context.Context, tenantID, siteID string) ([]Measure, error) {
	s.measuresCalls++
	if s.measuresCalls == 1 {
		return nil, nil
	}
	return s.memoryStore.Measures(ctx, tenantID, siteID)
}

func TestReconcileCandidateDispatchesImplementsPlannedMeasureAfterErrCommandCited(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	execAt := now.Add(-2 * time.Hour)
	baseStore := newMemoryStore()
	store := &racyMeasureStore{memoryStore: baseStore}
	dispatches := newMemoryDispatchStore()
	cmdID := cmdUUID(10)
	commands := &stubCommandStatusSource{
		outcomes: map[string]CommandOutcome{
			cmdID: {CommandID: cmdID, Status: "SUCCEEDED", ExecutedAt: &execAt, Settled: true},
		},
	}
	service := newAdoptionTestService(t, store, dispatches, commands, now)

	planned, err := service.Register(t.Context(), MeasureInput{
		TenantID: testTenant, SiteID: testSite, Name: "并发措施", Kind: KindSetpointReset,
		PlannedAt: execAt, Evidence: "auto", EvidenceCommandID: &cmdID, Actor: testActor,
	})
	if err != nil {
		t.Fatal(err)
	}
	store.measuresCalls = 0
	if _, _, err := service.RegisterCandidateDispatch(t.Context(), CandidateDispatchInput{
		TenantID: testTenant, SiteID: testSite, CommandIntentID: cmdID,
		CandidateSource: CandidateSourceSupplySetpoint, CandidateRef: "rec-10",
		MeasureName: "并发措施", MeasureKind: KindSetpointReset, ActorID: testActor,
	}); err != nil {
		t.Fatal(err)
	}

	summary, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Adopted != 1 || store.measuresCalls < 3 {
		t.Fatalf("expected ErrCommandCited race to implement and adopt planned measure, summary=%+v calls=%d", summary, store.measuresCalls)
	}
	updated, err := baseStore.Measure(t.Context(), testTenant, testSite, planned.ID)
	if err != nil || updated.Status != StatusImplemented || updated.Baseline == nil {
		t.Fatalf("planned measure was not implemented after ErrCommandCited: %+v err=%v", updated, err)
	}
	row, _ := dispatches.get(testTenant, testSite, cmdID)
	if row.AdoptionStatus != AdoptionStatusAdopted || row.AdoptedMeasureID == nil || *row.AdoptedMeasureID != planned.ID {
		t.Fatalf("dispatch unexpected state: %+v", row)
	}
}

func TestReconcileCandidateDispatchesClampsFailedUpdatedAtOnClockSkew(t *testing.T) {
	createdAt := time.Date(2026, 12, 19, 10, 0, 0, 0, shanghai)
	currentTime := createdAt
	dispatches := newMemoryDispatchStore()
	cmdID := cmdUUID(11)
	commands := &stubCommandStatusSource{
		outcomes: map[string]CommandOutcome{
			cmdID: {CommandID: cmdID, Status: "FAILED", Settled: true},
		},
	}
	service := newAdoptionTestService(t, newMemoryStore(), dispatches, commands, createdAt)
	service.now = func() time.Time { return currentTime }

	registered, _, err := service.RegisterCandidateDispatch(t.Context(), CandidateDispatchInput{
		TenantID: testTenant, SiteID: testSite, CommandIntentID: cmdID,
		CandidateSource: CandidateSourceStagingStop, CandidateRef: "rec-11",
		MeasureName: "时钟回拨测试", MeasureKind: KindControlSequence, ActorID: testActor,
	})
	if err != nil {
		t.Fatal(err)
	}
	currentTime = createdAt.Add(-5 * time.Minute)

	summary, err := service.ReconcilePendingCandidateDispatches(t.Context(), 100)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Failed != 1 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	row, _ := dispatches.get(testTenant, testSite, cmdID)
	if row.AdoptionStatus != AdoptionStatusCommandFailed || !row.UpdatedAt.Equal(registered.CreatedAt) {
		t.Fatalf("expected UpdatedAt clamped to CreatedAt %v, got %+v", registered.CreatedAt, row)
	}
}

func TestGatewayCommandStatusClientRequestsExpectedEndpointAndTenant(t *testing.T) {
	var gotPath, gotTenant string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotTenant = r.Header.Get("X-Tenant-ID")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"commandId":"` + cmdUUID(7) + `","status":"SUCCEEDED","executedAt":"2026-12-19T01:00:00Z","settled":true}`))
	}))
	defer server.Close()

	client, err := NewGatewayCommandStatusClientWithHTTP(server.URL, server.Client())
	if err != nil {
		t.Fatal(err)
	}
	outcome, err := client.CommandOutcome(t.Context(), testTenant, testSite, cmdUUID(7))
	if err != nil {
		t.Fatal(err)
	}
	if gotPath != "/api/v1/sites/"+testSite+"/savings/command-status/"+cmdUUID(7) || gotTenant != testTenant {
		t.Fatalf("unexpected request path=%s tenant=%s", gotPath, gotTenant)
	}
	if outcome.Status != "SUCCEEDED" || !outcome.Settled || outcome.ExecutedAt == nil {
		t.Fatalf("unexpected outcome: %+v", outcome)
	}
}
