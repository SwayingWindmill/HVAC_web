package mv

import (
	"context"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/fixedpoint"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

const (
	demandStatusLiveSurgeImminent = "LIVE_SURGE_IMMINENT"
	demandStatusForecastBreach    = "FORECAST_BREACH"
	demandOverlapTolerance        = 15 * time.Minute
	dispatchDefaultDuration       = 30 * time.Minute
	demandCitationSourceMeasure   = "MEASURE"
	demandCitationSourceDispatch  = "DISPATCH_DEMAND_SHAVING"
)

var billingMonthPattern = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])$`)

// DemandEvaluationRecord is one persisted demand-shaving evaluation read by M&V.
type DemandEvaluationRecord struct {
	EvaluatedAt             time.Time
	Status                  string
	BillingMode             tariffmodel.DemandBillingMode
	EffectiveCeilingKW      float64
	MonthMeteredPeakKW      float64
	ProjectedDemandKW       *float64
	MarginalDemandRatePerKW float64
	RequiredReductionKW     float64
}

// DemandCitation links an executed command (from a measure or demand-shaving dispatch) to a time window.
type DemandCitation struct {
	CommandID  string
	SourceKind string
	StartedAt  time.Time
	EndedAt    *time.Time
}

// DemandSavingsContext bundles policy, timezone, evaluations, and command citations for one billing month.
type DemandSavingsContext struct {
	Policy                 tariffmodel.SiteDemandPolicy
	Location               *time.Location
	Evaluations            []DemandEvaluationRecord
	Citations              []DemandCitation
	BaselineOrWeatherCapKW float64
}

// MonthlyDemandResult is one verified monthly demand-charge saving record.
type MonthlyDemandResult struct {
	TenantID                string    `json:"tenantId,omitempty"`
	SiteID                  string    `json:"siteId,omitempty"`
	BillingMonth            string    `json:"billingMonth"`
	BillingMode             string    `json:"billingMode"`
	CounterfactualPeakKW    float64   `json:"counterfactualPeakKw"`
	TargetCeilingKW         float64   `json:"targetCeilingKw"`
	ActualBilledPeakKW      float64   `json:"actualBilledPeakKw"`
	AvoidedDemandKW         float64   `json:"avoidedDemandKw"`
	DemandRatePerKW         float64   `json:"demandRatePerKw"`
	AvoidedDemandCostCNY    float64   `json:"avoidedDemandCostCny"`
	VerifiedShavingCommands int       `json:"verifiedShavingCommands"`
	VerifiedAt              time.Time `json:"verifiedAt"`
}

// DemandSavingsSummary aggregates verified monthly demand-charge savings across a date range.
// It is reported separately from daily energy-only Totals to prevent double counting.
type DemandSavingsSummary struct {
	MonthCount              int     `json:"monthCount"`
	AvoidedDemandKW         float64 `json:"avoidedDemandKw"`
	AvoidedDemandCostCNY    float64 `json:"avoidedDemandCostCny"`
	VerifiedShavingCommands int     `json:"verifiedShavingCommands"`
}

// DemandSavingsStore loads demand evaluation context and persists monthly demand verification rows.
type DemandSavingsStore interface {
	LoadDemandSavingsContext(ctx context.Context, tenantID, siteID, billingMonth string) (DemandSavingsContext, error)
	SaveMonthlyDemandResult(ctx context.Context, result MonthlyDemandResult) error
	ListMonthlyDemandResults(ctx context.Context, tenantID, siteID string) ([]MonthlyDemandResult, error)
}

func nonNegativeFiniteFloat(value float64) float64 {
	if !isFiniteFloat(value) || value < 0 {
		return 0
	}
	return value
}

func monthBoundsUTC(billingMonth string, loc *time.Location) (time.Time, time.Time, bool) {
	if !billingMonthPattern.MatchString(billingMonth) {
		return time.Time{}, time.Time{}, false
	}
	if loc == nil {
		loc = time.UTC
	}
	year, errY := strconv.Atoi(billingMonth[:4])
	month, errM := strconv.Atoi(billingMonth[5:7])
	if errY != nil || errM != nil {
		return time.Time{}, time.Time{}, false
	}
	start := time.Date(year, time.Month(month), 1, 0, 0, 0, 0, loc)
	return start.UTC(), start.AddDate(0, 1, 0).UTC(), true
}

func citationOverlapsEvaluation(citation DemandCitation, evalAt time.Time) bool {
	if strings.TrimSpace(citation.CommandID) == "" || citation.StartedAt.IsZero() {
		return false
	}
	start := citation.StartedAt.UTC()
	end := citation.EndedAt
	if end != nil && end.Before(start) {
		return false
	}
	if citation.SourceKind == demandCitationSourceDispatch && end == nil {
		defaultEnd := start.Add(dispatchDefaultDuration)
		end = &defaultEnd
	}
	if start.After(evalAt.Add(demandOverlapTolerance)) {
		return false
	}
	if end != nil && end.UTC().Before(evalAt.Add(-demandOverlapTolerance)) {
		return false
	}
	return true
}

// EvaluateMonthlyDemandSavings computes conservative monthly demand-charge savings using Decimal6 math.
// Only billing months with at least one command-backed measure or DEMAND_SHAVING dispatch overlapping
// a LIVE_SURGE_IMMINENT or FORECAST_BREACH evaluation are verified.
func EvaluateMonthlyDemandSavings(ctx DemandSavingsContext, billingMonth string, verifiedAt time.Time) (MonthlyDemandResult, bool) {
	loc := ctx.Location
	if loc == nil {
		loc = time.UTC
	}
	startUTC, endUTC, ok := monthBoundsUTC(billingMonth, loc)
	if !ok {
		return MonthlyDemandResult{}, false
	}
	mode := ctx.Policy.BillingMode
	if !ctx.Policy.Enabled || mode == "" || mode == tariffmodel.DemandBillingNone {
		return MonthlyDemandResult{}, false
	}

	var actualPeakKW, maxProjectedKW, maxOverlapRate, maxEvalCeilingKW float64
	verifiedCommands := map[string]struct{}{}
	for _, ev := range ctx.Evaluations {
		at := ev.EvaluatedAt.UTC()
		if at.IsZero() || at.Before(startUTC) || !at.Before(endUTC) {
			continue
		}
		if peak := nonNegativeFiniteFloat(ev.MonthMeteredPeakKW); peak > actualPeakKW {
			actualPeakKW = peak
		}
		if ceiling := nonNegativeFiniteFloat(ev.EffectiveCeilingKW); ceiling > maxEvalCeilingKW {
			maxEvalCeilingKW = ceiling
		}
		if ev.Status != demandStatusLiveSurgeImminent && ev.Status != demandStatusForecastBreach {
			continue
		}
		overlapped := false
		for _, citation := range ctx.Citations {
			if citationOverlapsEvaluation(citation, at) {
				verifiedCommands[strings.TrimSpace(citation.CommandID)] = struct{}{}
				overlapped = true
			}
		}
		if !overlapped {
			continue
		}
		projected := 0.0
		if ev.ProjectedDemandKW != nil && isFiniteFloat(*ev.ProjectedDemandKW) && *ev.ProjectedDemandKW >= 0 {
			projected = *ev.ProjectedDemandKW
		} else if ceil, req := nonNegativeFiniteFloat(ev.EffectiveCeilingKW), nonNegativeFiniteFloat(ev.RequiredReductionKW); ceil > 0 && req > 0 {
			projected = ceil + req
		} else {
			projected = nonNegativeFiniteFloat(ev.MonthMeteredPeakKW)
		}
		if projected > maxProjectedKW {
			maxProjectedKW = projected
		}
		if rate := nonNegativeFiniteFloat(ev.MarginalDemandRatePerKW); rate > maxOverlapRate {
			maxOverlapRate = rate
		}
	}
	if len(verifiedCommands) == 0 {
		return MonthlyDemandResult{}, false
	}

	capKW := maxProjectedKW
	if isFiniteFloat(ctx.BaselineOrWeatherCapKW) && ctx.BaselineOrWeatherCapKW > 0 {
		capKW = ctx.BaselineOrWeatherCapKW
	}
	counterfactualKW := math.Max(actualPeakKW, math.Min(maxProjectedKW, capKW))

	targetCeilingKW := nonNegativeFiniteFloat(tariffmodel.ComputeEffectiveDemandCeiling(ctx.Policy, actualPeakKW).EffectiveCeilingKW)
	if targetCeilingKW == 0 && maxEvalCeilingKW > 0 {
		targetCeilingKW = maxEvalCeilingKW
	}

	ratePerKW := nonNegativeFiniteFloat(ctx.Policy.MonthlyDemandRatePerKW)
	if mode == tariffmodel.DemandBillingTouPeriodMaxKW && maxOverlapRate > 0 {
		ratePerKW = maxOverlapRate
	}

	cfDec, err := fixedpoint.FromFloat64(counterfactualKW)
	if err != nil {
		return MonthlyDemandResult{}, false
	}
	actualDec, err := fixedpoint.FromFloat64(actualPeakKW)
	if err != nil {
		return MonthlyDemandResult{}, false
	}
	ceilingDec, err := fixedpoint.FromFloat64(targetCeilingKW)
	if err != nil {
		return MonthlyDemandResult{}, false
	}
	rateDec, err := fixedpoint.FromFloat64(ratePerKW)
	if err != nil {
		return MonthlyDemandResult{}, false
	}
	cfDec = cfDec.RoundHalfUp(2)
	actualDec = actualDec.RoundHalfUp(2)
	ceilingDec = ceilingDec.RoundHalfUp(2)
	avoidedDec := fixedpoint.Zero
	if cfDec > actualDec {
		avoidedDec, err = cfDec.Sub(actualDec)
		if err != nil {
			return MonthlyDemandResult{}, false
		}
	}
	costDec, err := avoidedDec.Mul(rateDec)
	if err != nil {
		return MonthlyDemandResult{}, false
	}
	costDec = costDec.RoundHalfUp(2)
	if verifiedAt.IsZero() {
		verifiedAt = time.Now().UTC()
	}
	return MonthlyDemandResult{
		BillingMonth:            billingMonth,
		BillingMode:             string(mode),
		CounterfactualPeakKW:    cfDec.Float64(),
		TargetCeilingKW:         ceilingDec.Float64(),
		ActualBilledPeakKW:      actualDec.Float64(),
		AvoidedDemandKW:         avoidedDec.Float64(),
		DemandRatePerKW:         rateDec.Float64(),
		AvoidedDemandCostCNY:    costDec.Float64(),
		VerifiedShavingCommands: len(verifiedCommands),
		VerifiedAt:              verifiedAt.UTC(),
	}, true
}

// SummarizeDemandSavings totals verified demand-charge months overlapping [fromDate, toDate].
func SummarizeDemandSavings(months []MonthlyDemandResult, fromDate, toDate string) *DemandSavingsSummary {
	if len(fromDate) < 7 || len(toDate) < 7 {
		return nil
	}
	fromMonth, toMonth := fromDate[:7], toDate[:7]
	var count, commands int
	totalKW, totalCost := fixedpoint.Zero, fixedpoint.Zero
	for _, row := range months {
		if row.BillingMonth < fromMonth || row.BillingMonth > toMonth {
			continue
		}
		if kwDec, err := fixedpoint.FromFloat64(nonNegativeFiniteFloat(row.AvoidedDemandKW)); err == nil {
			if next, addErr := totalKW.Add(kwDec); addErr == nil {
				totalKW = next
			}
		}
		if costDec, err := fixedpoint.FromFloat64(nonNegativeFiniteFloat(row.AvoidedDemandCostCNY)); err == nil {
			if next, addErr := totalCost.Add(costDec); addErr == nil {
				totalCost = next
			}
		}
		commands += max(0, row.VerifiedShavingCommands)
		count++
	}
	if count == 0 {
		return nil
	}
	return &DemandSavingsSummary{
		MonthCount:              count,
		AvoidedDemandKW:         totalKW.RoundHalfUp(2).Float64(),
		AvoidedDemandCostCNY:    totalCost.RoundHalfUp(2).Float64(),
		VerifiedShavingCommands: commands,
	}
}
