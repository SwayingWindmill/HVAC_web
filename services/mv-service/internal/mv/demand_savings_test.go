package mv

import (
	"context"
	"math"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

func TestEvaluateMonthlyDemandSavingsConservativeCounterfactualAndRounding(t *testing.T) {
	projHigh := 640.55
	evalTime := time.Date(2026, 10, 15, 14, 10, 0, 0, shanghai)
	endTime := evalTime.Add(2 * time.Hour)

	t.Run("verifies month with overlapping command-backed measure and Decimal6 cost", func(t *testing.T) {
		ctx := DemandSavingsContext{
			Policy: tariffmodel.SiteDemandPolicy{
				Enabled:                true,
				BillingMode:            tariffmodel.DemandBillingMonthlyMaxKW,
				MonthlyDemandRatePerKW: 38.5,
				TargetDemandKW:         600,
				WarningShare:           0.9,
			},
			Location: shanghai,
			Evaluations: []DemandEvaluationRecord{
				{
					EvaluatedAt:        evalTime,
					Status:             demandStatusLiveSurgeImminent,
					BillingMode:        tariffmodel.DemandBillingMonthlyMaxKW,
					EffectiveCeilingKW: 600,
					MonthMeteredPeakKW: 580.2,
					ProjectedDemandKW:  &projHigh,
				},
			},
			Citations: []DemandCitation{
				{CommandID: "cmd-1", SourceKind: demandCitationSourceMeasure, StartedAt: evalTime.Add(-5 * time.Minute), EndedAt: &endTime},
				// Duplicate command ID from dispatch table must not double count.
				{CommandID: "cmd-1", SourceKind: demandCitationSourceDispatch, StartedAt: evalTime.Add(-2 * time.Minute)},
				{CommandID: "cmd-2", SourceKind: demandCitationSourceDispatch, StartedAt: evalTime},
			},
		}
		got, ok := EvaluateMonthlyDemandSavings(ctx, "2026-10", evalTime.Add(24*time.Hour))
		if !ok {
			t.Fatal("expected verified demand savings")
		}
		if got.VerifiedShavingCommands != 2 {
			t.Fatalf("VerifiedShavingCommands = %d, want 2", got.VerifiedShavingCommands)
		}
		if got.CounterfactualPeakKW != 640.55 || got.ActualBilledPeakKW != 580.2 || got.AvoidedDemandKW != 60.35 {
			t.Fatalf("unexpected peaks: %+v", got)
		}
		if got.AvoidedDemandCostCNY != 2323.48 {
			t.Fatalf("AvoidedDemandCostCNY = %.2f, want 2323.48", got.AvoidedDemandCostCNY)
		}
	})

	t.Run("clamps counterfactual by baselineOrWeatherCapKW and floors avoided at zero", func(t *testing.T) {
		ctx := DemandSavingsContext{
			Policy: tariffmodel.SiteDemandPolicy{
				Enabled:                true,
				BillingMode:            tariffmodel.DemandBillingTouPeriodMaxKW,
				MonthlyDemandRatePerKW: 20,
				TargetDemandKW:         600,
				WarningShare:           0.9,
			},
			Location:               shanghai,
			BaselineOrWeatherCapKW: 610.0,
			Evaluations: []DemandEvaluationRecord{
				{
					EvaluatedAt:             evalTime,
					Status:                  demandStatusForecastBreach,
					BillingMode:             tariffmodel.DemandBillingTouPeriodMaxKW,
					EffectiveCeilingKW:      600,
					MonthMeteredPeakKW:      595.0,
					ProjectedDemandKW:       &projHigh,
					MarginalDemandRatePerKW: 42.0,
				},
			},
			Citations: []DemandCitation{
				{CommandID: "cmd-3", SourceKind: demandCitationSourceMeasure, StartedAt: evalTime.Add(-10 * time.Minute)},
			},
		}
		got, ok := EvaluateMonthlyDemandSavings(ctx, "2026-10", evalTime)
		if !ok || got.CounterfactualPeakKW != 610 || got.AvoidedDemandKW != 15 || got.DemandRatePerKW != 42 || got.AvoidedDemandCostCNY != 630 {
			t.Fatalf("unexpected clamped result: ok=%t got=%+v", ok, got)
		}

		// When actual peak already exceeds cap, avoided is strictly 0.
		ctx.Evaluations[0].MonthMeteredPeakKW = 620
		got, ok = EvaluateMonthlyDemandSavings(ctx, "2026-10", evalTime)
		if !ok || got.CounterfactualPeakKW != 620 || got.AvoidedDemandKW != 0 || got.AvoidedDemandCostCNY != 0 {
			t.Fatalf("expected zero avoided when actual > cap: ok=%t got=%+v", ok, got)
		}
	})

	t.Run("skips disabled policy, non-breach statuses, non-overlapping commands, and guards NaN/Inf", func(t *testing.T) {
		nanVal := math.NaN()
		infVal := math.Inf(1)
		base := DemandSavingsContext{
			Policy:   tariffmodel.SiteDemandPolicy{Enabled: true, BillingMode: tariffmodel.DemandBillingMonthlyMaxKW, MonthlyDemandRatePerKW: 38},
			Location: shanghai,
			Evaluations: []DemandEvaluationRecord{
				{EvaluatedAt: evalTime, Status: "FORECAST_WARNING", MonthMeteredPeakKW: 500, ProjectedDemandKW: &projHigh},
			},
			Citations: []DemandCitation{{CommandID: "cmd-x", SourceKind: demandCitationSourceMeasure, StartedAt: evalTime}},
		}
		if _, ok := EvaluateMonthlyDemandSavings(base, "2026-10", evalTime); ok {
			t.Fatal("FORECAST_WARNING must not verify demand savings")
		}
		base.Evaluations[0].Status = demandStatusLiveSurgeImminent
		base.Citations[0].StartedAt = evalTime.Add(2 * time.Hour)
		if _, ok := EvaluateMonthlyDemandSavings(base, "2026-10", evalTime); ok {
			t.Fatal("non-overlapping command must not verify demand savings")
		}
		base.Citations[0].StartedAt = evalTime
		base.Policy.Enabled = false
		if _, ok := EvaluateMonthlyDemandSavings(base, "2026-10", evalTime); ok {
			t.Fatal("disabled policy must not verify demand savings")
		}
		base.Policy.Enabled = true
		base.Evaluations[0].MonthMeteredPeakKW = nanVal
		base.Evaluations[0].ProjectedDemandKW = &infVal
		if got, ok := EvaluateMonthlyDemandSavings(base, "2026-10", evalTime); !ok || got.AvoidedDemandKW != 0 || got.AvoidedDemandCostCNY != 0 {
			t.Fatalf("NaN/Inf must degrade to zero safely: ok=%t got=%+v", ok, got)
		}
	})
}

func TestSummarizeDemandSavingsAndHTTPEndpoints(t *testing.T) {
	months := []MonthlyDemandResult{
		{BillingMonth: "2026-09", AvoidedDemandKW: 12.5, AvoidedDemandCostCNY: 500, VerifiedShavingCommands: 1},
		{BillingMonth: "2026-10", AvoidedDemandKW: 20.25, AvoidedDemandCostCNY: 810.5, VerifiedShavingCommands: 2},
	}
	if sum := SummarizeDemandSavings(months, "2026-10-01", "2026-10-31"); sum == nil || sum.MonthCount != 1 || sum.AvoidedDemandKW != 20.25 || sum.AvoidedDemandCostCNY != 810.5 || sum.VerifiedShavingCommands != 2 {
		t.Fatalf("unexpected oct summary: %+v", sum)
	}
	if sum := SummarizeDemandSavings(months, "2026-11-01", "2026-11-30"); sum != nil {
		t.Fatalf("expected nil summary for empty month range, got %+v", sum)
	}

	mem := &demandMemoryStore{
		memoryStore: newMemoryStore(),
		demandCtx: DemandSavingsContext{
			Policy:   tariffmodel.SiteDemandPolicy{Enabled: true, BillingMode: tariffmodel.DemandBillingMonthlyMaxKW, MonthlyDemandRatePerKW: 40, TargetDemandKW: 500, WarningShare: 0.9},
			Location: shanghai,
			Evaluations: []DemandEvaluationRecord{{
				EvaluatedAt:        time.Date(2026, 10, 18, 15, 0, 0, 0, shanghai),
				Status:             demandStatusLiveSurgeImminent,
				BillingMode:        tariffmodel.DemandBillingMonthlyMaxKW,
				EffectiveCeilingKW: 500,
				MonthMeteredPeakKW: 495,
				ProjectedDemandKW:  mvFloatPtr(525),
			}},
			Citations: []DemandCitation{{
				CommandID:  "01990000-7000-7000-8000-000000000099",
				SourceKind: demandCitationSourceMeasure,
				StartedAt:  time.Date(2026, 10, 18, 14, 55, 0, 0, shanghai),
			}},
		},
	}
	service := newTestService(t, mem, plantHistory{})
	if err := service.VerifyDueDays(t.Context(), testTenant, testSite, time.Date(2026, 10, 20, 2, 0, 0, 0, shanghai)); err != nil {
		t.Fatal(err)
	}
	handler := newTestHandler(t, service)

	status, body := call(t, handler, "GET", "/v1/sites/"+testSite+"/savings/demand-months", "")
	rows, _ := body["months"].([]any)
	if status != 200 || len(rows) != 1 {
		t.Fatalf("demand-months = %d %v", status, body)
	}
	status, summary := call(t, handler, "GET", "/v1/sites/"+testSite+"/savings/summary?from=2026-10-01&to=2026-10-31", "")
	totals, _ := summary["totals"].(map[string]any)
	demandSummary, _ := summary["demandSavings"].(map[string]any)
	if status != 200 || totals["avoidedCost"] != float64(0) || demandSummary == nil || demandSummary["avoidedDemandCostCny"] != float64(1200) {
		t.Fatalf("summary must keep totals energy-only and expose demandSavings separately: %d %v", status, summary)
	}
}

type demandMemoryStore struct {
	*memoryStore
	demandCtx DemandSavingsContext
	saved     map[string]MonthlyDemandResult
}

func (s *demandMemoryStore) LoadDemandSavingsContext(_ context.Context, _, _, _ string) (DemandSavingsContext, error) {
	return s.demandCtx, nil
}

func (s *demandMemoryStore) SaveMonthlyDemandResult(_ context.Context, result MonthlyDemandResult) error {
	if s.saved == nil {
		s.saved = map[string]MonthlyDemandResult{}
	}
	s.saved[result.BillingMonth] = result
	return nil
}

func (s *demandMemoryStore) ListMonthlyDemandResults(_ context.Context, _, _ string) ([]MonthlyDemandResult, error) {
	out := make([]MonthlyDemandResult, 0, len(s.saved))
	for _, row := range s.saved {
		out = append(out, row)
	}
	return out, nil
}
