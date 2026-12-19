package fdd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/schedulerjob"
)

type bypassMemoryStore struct {
	*memoryStore
	bypassRule *BypassMixingRuleRevision
}

func (s *bypassMemoryStore) CurrentBypassRule(_ context.Context, _, _ string, _ time.Time) (BypassMixingRuleRevision, bool, error) {
	if s.bypassRule == nil {
		return DefaultBypassMixingRule(), false, nil
	}
	return *s.bypassRule, true, nil
}

func songyaxuanBypassTwin(withIsolation bool) planttwin.SiteTwin {
	loopID := "01a14000-3000-7000-8000-000000000009"
	chillerIDs := []string{
		"01a14000-3000-7000-8000-000000000003",
		"01a14000-3000-7000-8000-000000000004",
		"01a14000-3000-7000-8000-000000000005",
		"01a14000-3000-7000-8000-000000000006",
	}
	meterIDs := []string{
		"01a14000-4000-7000-8000-000000000003",
		"01a14000-4000-7000-8000-000000000004",
		"01a14000-4000-7000-8000-000000000005",
		"01a14000-4000-7000-8000-000000000006",
	}
	units := []planttwin.PlantUnit{
		{AssetID: loopID, AssetCode: "chw-loop", AssetType: planttwin.AssetTypeChilledWaterLoop},
	}
	var edges []planttwin.HydraulicEdge
	bindings := []planttwin.PointBinding{
		{PointID: "pt-sup", DeviceID: songyaxuanLoop, PointCode: supplyTemperatureKey, PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeAsset, AssetID: loopID, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleSupplyWaterTemp},
		{PointID: "pt-ret", DeviceID: songyaxuanLoop, PointCode: returnTemperatureKey, PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeAsset, AssetID: loopID, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleReturnWaterTemp},
		{PointID: "pt-load", DeviceID: songyaxuanLoop, PointCode: coolingLoadKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: loopID, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleCoolingLoad},
	}
	for i, cid := range chillerIDs {
		mid := meterIDs[i]
		units = append(units, planttwin.PlantUnit{AssetID: cid, AssetCode: fmt.Sprintf("ch-%c", 'a'+i), AssetType: planttwin.AssetTypeChiller})
		edges = append(edges, planttwin.HydraulicEdge{FromAssetID: cid, ToAssetID: loopID, RelationshipRole: planttwin.RelationshipServes})
		bindings = append(bindings,
			planttwin.PointBinding{PointID: fmt.Sprintf("pt-kw-%d", i), DeviceID: mid, PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: cid, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
			planttwin.PointBinding{PointID: fmt.Sprintf("pt-run-%d", i), DeviceID: mid, PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: cid, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
			planttwin.PointBinding{PointID: fmt.Sprintf("pt-lwt-%d", i), DeviceID: mid, PointCode: "chw_leaving_temp", PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeAsset, AssetID: cid, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleCHWLeavingTemp},
		)
		if withIsolation {
			vid := fmt.Sprintf("01a14000-3500-7000-8000-00000000000%d", i+1)
			units = append(units, planttwin.PlantUnit{AssetID: vid, AssetCode: fmt.Sprintf("iv-%c", 'a'+i), AssetType: planttwin.AssetTypeIsolationValve})
			edges = append(edges, planttwin.HydraulicEdge{FromAssetID: vid, ToAssetID: cid, RelationshipRole: planttwin.RelationshipIsolates})
		}
	}
	return planttwin.SiteTwin{
		Scope:          planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
		Units:          units,
		HydraulicEdges: edges,
		PointBindings:  bindings,
	}
}

func appendEvapLeavingSeries(samples []Sample, from time.Time, minutes int, tempC float64) []Sample {
	out := append([]Sample(nil), samples...)
	for _, dev := range []string{
		"01a14000-4000-7000-8000-000000000003",
		"01a14000-4000-7000-8000-000000000004",
		"01a14000-4000-7000-8000-000000000005",
		"01a14000-4000-7000-8000-000000000006",
	} {
		for m := 0; m < minutes; m++ {
			at := from.Add(time.Duration(m) * time.Minute)
			out = append(out, Sample{
				DeviceID:      dev,
				Key:           "chw_leaving_temp",
				Minute:        at,
				ObservationID: fmt.Sprintf("evap-%s-%02d", dev[len(dev)-2:], m),
				PointType:     "TELEMETRY",
				ValueType:     "NUMBER",
				Unit:          "Cel",
				Quality:       "GOOD",
				Number:        tempC,
				HasNumber:     true,
			})
		}
	}
	return out
}

func TestSongyaxuanBypassMixingReplayAndPayback(t *testing.T) {
	t.Run("high load replay detects bypass mixing and calculates retrofit payback", func(t *testing.T) {
		at := time.Date(2026, 10, 16, 10, 30, 0, 0, time.UTC)
		from := at.Add(-25 * time.Minute)
		samples := appendEvapLeavingSeries(replayFixture(t, "songyaxuan-high-load-2026-10-16T1030Z.jsonl"), from, 25, 5.0)

		rule := DefaultBypassMixingRule()
		rule.ID = "01990000-9500-7000-8000-000000000099"
		rule.Revision = 1
		rule.WindowMinutes = 15
		store := &bypassMemoryStore{memoryStore: newStore(), bypassRule: &rule}
		loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(false))
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{samples: samples}, func() time.Time { return at.Add(time.Minute) })
		if err != nil {
			t.Fatal(err)
		}

		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{
			TenantID: songyaxuanTenant,
			SiteID:   songyaxuanSite,
			At:       at,
		})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != "FINDING" || res.Detail == nil || res.Finding == nil || len(store.findings) != 1 {
			t.Fatalf("unexpected bypass result: %+v findings=%d", res, len(store.findings))
		}
		d := res.Detail
		if d.RunningChillerCount != 2 || d.StoppedUnisolatedChillerCount != 2 || d.UnisolatedBranchCount != 4 {
			t.Fatalf("unexpected chiller counts: %+v", d)
		}
		if math.Abs(d.UncertaintySpreadK-0.297) > 0.01 {
			t.Fatalf("expected ~0.30 K RSS uncertainty spread, got %.3f", d.UncertaintySpreadK)
		}
		if d.MeanBypassRatioPct <= 20 || d.MeanMixingSpreadK <= 0.6 || d.WastedPowerKW <= 0 || d.EstimatedAnnualWasteCNY <= 0 {
			t.Fatalf("unexpected bypass metrics: %+v", d)
		}
		if d.EstimatedRetrofitCostCNY != 4*DefaultValveRetrofitCostCNY {
			t.Fatalf("retrofit cost = %.2f, want %.2f", d.EstimatedRetrofitCostCNY, 4*DefaultValveRetrofitCostCNY)
		}
		wantPayback := roundTo(d.EstimatedRetrofitCostCNY/(d.EstimatedAnnualWasteCNY/12.0), 1)
		if d.StaticPaybackMonths != wantPayback {
			t.Fatalf("payback = %.2f, want %.2f", d.StaticPaybackMonths, wantPayback)
		}
		if res.Finding.FindingType != StoppedBranchBypassRuleCode || res.Finding.ValueUnit != "%" || res.Finding.RuleRevisionID != rule.ID {
			t.Fatalf("unexpected finding metadata: %+v", res.Finding)
		}
		if res.Finding.DiagnosticDetail == nil || res.Finding.DiagnosticDetail.EstimatedRetrofitCostCNY != d.EstimatedRetrofitCostCNY {
			t.Fatalf("missing diagnostic detail on finding: %+v", res.Finding.DiagnosticDetail)
		}

		ongoing, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{
			TenantID: songyaxuanTenant,
			SiteID:   songyaxuanSite,
			At:       at.Add(time.Minute),
		})
		if err != nil {
			t.Fatal(err)
		}
		if ongoing.Status != "ONGOING" || ongoing.Finding == nil || ongoing.Finding.ID != res.Finding.ID || len(store.findings) != 1 {
			t.Fatalf("expected ONGOING dedup, got %+v findings=%d", ongoing, len(store.findings))
		}
	})

	t.Run("low delta-T fixture with default rule fallback detects bypass mixing", func(t *testing.T) {
		at := time.Date(2026, 10, 16, 0, 30, 0, 0, time.UTC)
		baseSamples := replayFixture(t, "songyaxuan-low-delta-t-2026-10-16T0030Z.jsonl")
		from := at.Add(-30 * time.Minute)
		extended := appendEvapLeavingSeries(baseSamples, from, 30, 4.2)
		for _, s := range baseSamples {
			if s.Minute.Equal(time.Date(2026, 10, 16, 0, 5, 0, 0, time.UTC)) {
				for m := 0; m < 5; m++ {
					cp := s
					cp.Minute = from.Add(time.Duration(m) * time.Minute)
					cp.ObservationID = fmt.Sprintf("%s-pad-%d", s.ObservationID, m)
					extended = append(extended, cp)
				}
			}
		}
		store := &bypassMemoryStore{memoryStore: newStore()}
		loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(false))
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{samples: extended}, func() time.Time { return at.Add(time.Minute) })
		if err != nil {
			t.Fatal(err)
		}

		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{
			TenantID: songyaxuanTenant,
			SiteID:   songyaxuanSite,
			At:       at,
		})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != "FINDING" || res.Rule.ID != DefaultBypassRuleRevisionID || res.Detail == nil {
			t.Fatalf("expected default-rule FINDING, got %+v", res)
		}
		if res.Detail.WastedPumpPowerKW <= 0 || res.Detail.ChillerLiftPenaltyKW <= 0 {
			t.Fatalf("expected both pump and lift penalties > 0, got %+v", res.Detail)
		}
	})
}

func TestBypassMixingSkipsAndSuppression(t *testing.T) {
	at := time.Date(2026, 10, 16, 10, 30, 0, 0, time.UTC)

	t.Run("all four chillers running skips bypass finding", func(t *testing.T) {
		from := at.Add(-30 * time.Minute)
		samples := appendEvapLeavingSeries(replayFixture(t, "songyaxuan-high-load-2026-10-16T1030Z.jsonl"), from, 30, 6.5)
		for i := range samples {
			if samples[i].Key == runStateKey {
				samples[i].Text = "RUNNING"
			}
		}
		for m := 0; m < 15; m++ {
			minute := from.Add(time.Duration(m) * time.Minute)
			samples = append(samples,
				Sample{DeviceID: songyaxuanLoop, Key: supplyTemperatureKey, Minute: minute, ObservationID: fmt.Sprintf("sup-%02d", m), PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD", Number: 7.4, HasNumber: true},
				Sample{DeviceID: songyaxuanLoop, Key: returnTemperatureKey, Minute: minute, ObservationID: fmt.Sprintf("ret-%02d", m), PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD", Number: 9.1, HasNumber: true},
			)
			for _, dev := range []string{
				"01a14000-4000-7000-8000-000000000003",
				"01a14000-4000-7000-8000-000000000004",
				"01a14000-4000-7000-8000-000000000005",
				"01a14000-4000-7000-8000-000000000006",
			} {
				samples = append(samples, Sample{DeviceID: dev, Key: runStateKey, Minute: minute, ObservationID: fmt.Sprintf("run-%s-%02d", dev[len(dev)-2:], m), PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: "RUNNING"})
			}
		}

		store := &bypassMemoryStore{memoryStore: newStore()}
		loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(false))
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{samples: samples}, func() time.Time { return at })
		if err != nil {
			t.Fatal(err)
		}
		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{TenantID: songyaxuanTenant, SiteID: songyaxuanSite, At: at})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != StatusClear || res.Reason != "ALL_CHILLERS_RUNNING" || res.Finding != nil || len(store.findings) != 0 {
			t.Fatalf("expected CLEAR ALL_CHILLERS_RUNNING, got %+v findings=%d", res, len(store.findings))
		}
	})

	t.Run("isolated plant returns NOT_APPLICABLE", func(t *testing.T) {
		store := &bypassMemoryStore{memoryStore: newStore()}
		loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(true))
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{}, func() time.Time { return at })
		if err != nil {
			t.Fatal(err)
		}
		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{TenantID: songyaxuanTenant, SiteID: songyaxuanSite, At: at})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != StatusNotApplicable || res.UnisolatedBranchCount != 0 || res.Finding != nil {
			t.Fatalf("expected NOT_APPLICABLE for isolated plant, got %+v", res)
		}
	})

	t.Run("off-schedule suppresses evaluation", func(t *testing.T) {
		twin := songyaxuanBypassTwin(false)
		twin.Timezone = "Asia/Shanghai"
		twin.Schedule = planttwin.OperatingSchedule{
			ScheduleID: "01a14000-7100-7000-8000-000000000001",
			Timezone:   "Asia/Shanghai",
			Slots: []planttwin.ScheduleSlot{
				{DayOfWeek: 1, StartMinute: 9 * 60, EndMinute: 18 * 60},
			},
		}
		store := &bypassMemoryStore{memoryStore: newStore()}
		loader, err := planttwin.NewStaticLoader(twin)
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{}, func() time.Time { return at })
		if err != nil {
			t.Fatal(err)
		}
		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{TenantID: songyaxuanTenant, SiteID: songyaxuanSite, At: at})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != StatusNotOperating || !res.Window.Suppressed || res.Reason != planttwin.OperatingStateOutsideSchedule || res.Finding != nil {
			t.Fatalf("expected off-schedule suppression, got %+v", res)
		}
	})

	t.Run("spread below threshold clears without finding", func(t *testing.T) {
		from := at.Add(-15 * time.Minute)
		baseSamples := replayFixture(t, "songyaxuan-high-load-2026-10-16T1030Z.jsonl")
		samples := append([]Sample(nil), baseSamples...)
		supplyByMin := make(map[time.Time]float64)
		for _, s := range baseSamples {
			if s.Key == supplyTemperatureKey {
				supplyByMin[s.Minute] = s.Number
			}
		}
		for _, dev := range []string{
			"01a14000-4000-7000-8000-000000000003",
			"01a14000-4000-7000-8000-000000000004",
			"01a14000-4000-7000-8000-000000000005",
			"01a14000-4000-7000-8000-000000000006",
		} {
			for m := 0; m < 15; m++ {
				minute := from.Add(time.Duration(m) * time.Minute)
				samples = append(samples, Sample{
					DeviceID: dev, Key: "chw_leaving_temp", Minute: minute,
					ObservationID: fmt.Sprintf("evap-low-%s-%02d", dev[len(dev)-2:], m),
					PointType:     "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD",
					Number: supplyByMin[minute] - 0.3, HasNumber: true,
				})
			}
		}
		rule := DefaultBypassMixingRule()
		rule.WindowMinutes = 15
		store := &bypassMemoryStore{memoryStore: newStore(), bypassRule: &rule}
		loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(false))
		if err != nil {
			t.Fatal(err)
		}
		service, err := NewService(store, loader, &loopEvidence{samples: samples}, func() time.Time { return at })
		if err != nil {
			t.Fatal(err)
		}
		res, err := service.EvaluateBypassMixing(t.Context(), BypassMixingRequest{TenantID: songyaxuanTenant, SiteID: songyaxuanSite, At: at})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != StatusClear || res.Finding != nil || len(store.findings) != 0 {
			t.Fatalf("expected CLEAR below spread threshold, got %+v findings=%d", res, len(store.findings))
		}
	})
}

type fakeBypassEvaluator struct {
	fakeFDDEvaluator
	bypassFn func(context.Context, BypassMixingRequest) (BypassMixingResult, error)
}

func (e fakeBypassEvaluator) EvaluateBypassMixing(ctx context.Context, input BypassMixingRequest) (BypassMixingResult, error) {
	return e.bypassFn(ctx, input)
}

func TestBypassMixingHTTPAndWorkerDispatch(t *testing.T) {
	now := time.Date(2026, 10, 16, 10, 30, 0, 0, time.UTC)
	fixture := newAuthFixture(t, now)
	store := &bypassMemoryStore{memoryStore: newStore()}
	loader, err := planttwin.NewStaticLoader(songyaxuanBypassTwin(true))
	if err != nil {
		t.Fatal(err)
	}
	svc, err := NewService(store, loader, &loopEvidence{}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewHTTPHandler(svc, fixture.config())
	if err != nil {
		t.Fatal(err)
	}
	token := fixture.context(t, testGatewaySPIFFE, WriteAction, songyaxuanTenant, songyaxuanSite)
	body := `{"tenantId":"` + songyaxuanTenant + `","siteId":"` + songyaxuanSite + `"}`
	req := presentedBy(httptest.NewRequest(http.MethodPost, "/v1/fdd/evaluate/bypass-mixing", bytes.NewBufferString(body)), testGatewaySPIFFE)
	req.Header.Set(ContextHeader, token)
	rec := serve(handler, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("HTTP status = %d, want 201: %s", rec.Code, rec.Body.String())
	}
	var httpRes BypassMixingResult
	if err := json.Unmarshal(rec.Body.Bytes(), &httpRes); err != nil {
		t.Fatal(err)
	}
	if httpRes.Status != StatusNotApplicable {
		t.Fatalf("expected NOT_APPLICABLE via HTTP, got %+v", httpRes)
	}

	var gotBypass BypassMixingRequest
	job := schedulerjob.Job{
		JobID: "01990000-1111-7000-8000-000000000009", JobType: EvaluationJobType, TriggerType: "SCHEDULE",
		TenantID: songyaxuanTenant, SiteID: songyaxuanSite, ScheduledFor: now, TimeoutSeconds: 30,
		Payload: []byte(`{"ruleCode":"STOPPED_BRANCH_BYPASS_MIXING"}`),
	}
	q := &fakeFDDQueue{jobs: []schedulerjob.Job{job}}
	err = RunScheduledEvaluationsWithLogger(context.Background(), q, fakeBypassEvaluator{
		bypassFn: func(_ context.Context, req BypassMixingRequest) (BypassMixingResult, error) {
			gotBypass = req
			return BypassMixingResult{Status: StatusNotApplicable, Reason: "INSUFFICIENT_UNISOLATED_PARALLEL_CHILLERS"}, nil
		},
	}, "w1", 4, slog.Default())
	if err != nil || q.completeCalls != 1 || q.failCalls != 0 || gotBypass.SiteID != songyaxuanSite {
		t.Fatalf("worker dispatch failed: err=%v complete=%d fail=%d req=%+v", err, q.completeCalls, q.failCalls, gotBypass)
	}
}

func TestParseBypassMixingParametersStrict(t *testing.T) {
	p, err := ParseBypassMixingParameters([]byte(`{"minimumBypassRatio":0.2,"valveRetrofitCostCny":5200}`))
	if err != nil || p.MinimumBypassRatio != 0.2 || p.ValveRetrofitCostCNY != 5200 || p.AnnualOperatingHours != DefaultAnnualOperatingHours {
		t.Fatalf("unexpected parsed params=%+v err=%v", p, err)
	}
	for name, raw := range map[string]string{
		"unknown field":      `{"foo":1}`,
		"ratio out of range": `{"minimumBypassRatio":1.2}`,
		"negative cost":      `{"valveRetrofitCostCny":-10}`,
		"trailing json":      `{}{}`,
	} {
		if _, err := ParseBypassMixingParameters([]byte(raw)); err == nil {
			t.Fatalf("%s unexpectedly accepted", name)
		}
	}
}
