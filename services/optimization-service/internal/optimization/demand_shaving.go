package optimization

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

const (
	DemandStatusDisabled, DemandStatusNormal                                                             = "DISABLED", "NORMAL"
	DemandStatusForecastWarning, DemandStatusForecastBreach                                              = "FORECAST_WARNING", "FORECAST_BREACH"
	DemandStatusLiveSurgeImminent, DemandStatusInsufficientData                                          = "LIVE_SURGE_IMMINENT", "INSUFFICIENT_DATA"
	DemandActionStaggerChillerStart, DemandActionStageCap, DemandActionSetpointTrim                      = "STAGGER_CHILLER_START", "DEMAND_STAGE_CAP", "DEMAND_SETPOINT_TRIM"
	defaultDemandBucketMinutes, defaultDemandSurgeMinElapsedMinutes, defaultDemandSurgeMaxElapsedMinutes = 15.0, 3.0, 14.5
	defaultDemandStaggerIntervalMinutes, defaultDemandPreCloseHorizonMinutes                             = 15, 45
	defaultDemandComfortMaxC, defaultDemandMinZoneMarginK, defaultDemandPreCloseZoneMarginK              = 26.0, 0.5, 0.8
	defaultDemandSetpointTrimMinK, defaultDemandSetpointTrimMaxK, defaultDemandSetpointPowerFracPerK     = 0.5, 1.5, 0.035
	defaultDemandForecastHorizon                                                                         = 24 * time.Hour
)

// DemandForecastPoint is one 15-minute SITE_LOAD forecast sample inside the look-ahead horizon.
type DemandForecastPoint struct {
	ForecastFor time.Time `json:"forecastFor"`
	LoadKW      float64   `json:"loadKw"`
	Quality     string    `json:"quality,omitempty"`
}

// DemandZoneTempSample is one zone temperature observation used to verify comfort margin.
type DemandZoneTempSample struct {
	PointID   string    `json:"pointId,omitempty"`
	ValueC    float64   `json:"valueC"`
	Quality   string    `json:"quality"`
	SampledAt time.Time `json:"sampledAt"`
}

// DemandBucketEvidence captures the in-progress 15-minute demand averaging window.
type DemandBucketEvidence struct {
	BucketStart    time.Time `json:"bucketStart"`
	ElapsedMinutes float64   `json:"elapsedMinutes"`
	ElapsedAvgKW   float64   `json:"elapsedAvgKw"`
	LivePowerKW    float64   `json:"livePowerKw"`
	SampleCount    int       `json:"sampleCount"`
}

// DemandChillerState carries live chiller metrics, lock state, and writable stop capabilities.
type DemandChillerState struct {
	AssetID                string            `json:"assetId"`
	AssetCode              string            `json:"assetCode,omitempty"`
	AssetName              string            `json:"assetName,omitempty"`
	RunState               string            `json:"runState"`
	PowerKW                float64           `json:"powerKw"`
	FeederAuxiliaryPowerKW float64           `json:"feederAuxiliaryPowerKw,omitempty"`
	COP                    *float64          `json:"cop,omitempty"`
	MarginalCOP            *float64          `json:"marginalCop,omitempty"`
	RunningSince           *time.Time        `json:"runningSince,omitempty"`
	LastStartedAt          *time.Time        `json:"lastStartedAt,omitempty"`
	SurgedRecently         bool              `json:"surgedRecently,omitempty"`
	LockMode               string            `json:"lockMode,omitempty"`
	LockReason             string            `json:"lockReason,omitempty"`
	CommandCapabilities    []string          `json:"commandCapabilities,omitempty"`
	CommandPointIDs        map[string]string `json:"commandPointIds,omitempty"`
}

// DemandShavingInput bundles all authoritative inputs for a deterministic demand-shaving pass.
type DemandShavingInput struct {
	TenantID, SiteID      string
	EvaluatedAt           time.Time
	Timezone              string
	SiteControlMode       string
	Policy                tariffmodel.SiteDemandPolicy
	TariffPeriods         []tariffmodel.Period
	HolidayDates          map[string]string
	MonthMeteredPeakKW    float64
	ForecastPoints        []DemandForecastPoint
	CurrentBucket         *DemandBucketEvidence
	Twin                  *planttwin.SiteTwin
	ScheduleEval          *planttwin.ScheduleEvaluation
	Chillers              []DemandChillerState
	ZoneTemps             []DemandZoneTempSample
	CurrentSupplyTempC    *float64
	SupplyTempMaxC        *float64
	ComfortMaxTempC       float64
	MinChillerRunDuration time.Duration
	MaxTelemetryAge       time.Duration
	RecentChillerStartAt  *time.Time
	CurrentChillerPowerKW float64
	SupportsVFDTrim       bool
	DataDiagnostics       []DemandShavingDiagnostic
}

// DemandForecastAlert reports a future 15-minute interval breaching or approaching the demand ceiling.
type DemandForecastAlert struct {
	ForecastFor             time.Time `json:"forecastFor"`
	LoadKW                  float64   `json:"loadKw"`
	Severity                string    `json:"severity"`
	ExcessKW                float64   `json:"excessKw"`
	MarginalDemandRatePerKW float64   `json:"marginalDemandRatePerKw"`
}

// DemandShavingAction is a capability-gated, non-executing recommendation for demand mitigation.
type DemandShavingAction struct {
	Kind                          string     `json:"kind"`
	Tier                          int        `json:"tier"`
	TargetAssetID                 string     `json:"targetAssetId,omitempty"`
	TargetAssetCode               string     `json:"targetAssetCode,omitempty"`
	TargetAssetName               string     `json:"targetAssetName,omitempty"`
	SuggestedCapability           string     `json:"suggestedCapability,omitempty"`
	SuggestedCommandPointID       string     `json:"suggestedCommandPointId,omitempty"`
	HoldUntil                     *time.Time `json:"holdUntil,omitempty"`
	SetpointDeltaC                *float64   `json:"setpointDeltaC,omitempty"`
	TargetSupplyTempC             *float64   `json:"targetSupplyTempC,omitempty"`
	PowerReductionKW              float64    `json:"powerReductionKw"`
	EstimatedPeakReductionKW      float64    `json:"estimatedPeakReductionKw"`
	AvoidedMonthlyDemandChargeCNY float64    `json:"avoidedMonthlyDemandChargeCny"`
	VFDTrimRecommended            bool       `json:"vfdTrimRecommended,omitempty"`
	Rationale                     string     `json:"rationale"`
}

// DemandShavingDiagnostic records gating, suppression, or data-gap explanations.
type DemandShavingDiagnostic struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

// DemandShavingEvaluation is the persisted and HTTP-exposed result of one demand evaluation.
type DemandShavingEvaluation struct {
	ID                      string                    `json:"id,omitempty"`
	TenantID                string                    `json:"tenantId"`
	SiteID                  string                    `json:"siteId"`
	EvaluatedAt             time.Time                 `json:"evaluatedAt"`
	Status                  string                    `json:"status"`
	BillingMode             string                    `json:"billingMode"`
	EffectiveCeilingKW      float64                   `json:"effectiveCeilingKw"`
	WarningThresholdKW      float64                   `json:"warningThresholdKw"`
	MonthMeteredPeakKW      float64                   `json:"monthMeteredPeakKw"`
	CurrentBucketStart      *time.Time                `json:"currentBucketStart,omitempty"`
	ElapsedMinutes          *float64                  `json:"elapsedMinutes,omitempty"`
	ElapsedAvgKW            *float64                  `json:"elapsedAvgKw,omitempty"`
	LivePowerKW             *float64                  `json:"livePowerKw,omitempty"`
	ProjectedDemandKW       *float64                  `json:"projectedDemandKw,omitempty"`
	RequiredReductionKW     float64                   `json:"requiredReductionKw"`
	MarginalDemandRatePerKW float64                   `json:"marginalDemandRatePerKw"`
	ActuationTier           string                    `json:"actuationTier"`
	SuppressedReason        string                    `json:"suppressedReason,omitempty"`
	ForecastAlerts          []DemandForecastAlert     `json:"forecastAlerts"`
	Actions                 []DemandShavingAction     `json:"actions"`
	Diagnostics             []DemandShavingDiagnostic `json:"diagnostics"`
}

type chillerStopCandidate struct {
	state      DemandChillerState
	netPowerKW float64
	effCOP     float64
	hasCOP     bool
	stopPoint  string
}

type demandEvalCtx struct {
	now                              time.Time
	input                            DemandShavingInput
	caps                             planttwin.PlantCapabilityProfile
	ceiling                          tariffmodel.EffectiveDemandCeiling
	marginalRate, remainingFrac      float64
	overshootKW, zoneMarginK         float64
	liveSurge, hasBreach, hasWarning bool
	hasZoneMargin                    bool
	minRunDur                        time.Duration
}

// EvaluateDemandShaving computes 24h forecast alerts, live 15-min window surge extrapolation,
// and capability-tiered demand mitigation recommendations without dispatching commands.
func EvaluateDemandShaving(input DemandShavingInput) DemandShavingEvaluation {
	now := input.EvaluatedAt.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	billingMode := input.Policy.BillingMode
	if billingMode == "" {
		billingMode = tariffmodel.DemandBillingNone
	}
	monthPeak := nonNegFiniteOrZero(input.MonthMeteredPeakKW)
	ceiling := tariffmodel.ComputeEffectiveDemandCeiling(input.Policy, monthPeak)

	var caps planttwin.PlantCapabilityProfile
	tier := string(planttwin.ActuationReadOnly)
	if input.Twin != nil {
		caps = input.Twin.DeriveCapabilities()
		tier = string(caps.Actuation)
	}
	eval := DemandShavingEvaluation{
		TenantID: input.TenantID, SiteID: input.SiteID, EvaluatedAt: now,
		Status: DemandStatusNormal, BillingMode: string(billingMode),
		EffectiveCeilingKW: round(ceiling.EffectiveCeilingKW, 2),
		WarningThresholdKW: round(ceiling.WarningThresholdKW, 2),
		MonthMeteredPeakKW: round(monthPeak, 2),
		ActuationTier:      tier,
		ForecastAlerts:     []DemandForecastAlert{}, Actions: []DemandShavingAction{},
		Diagnostics: append([]DemandShavingDiagnostic{}, input.DataDiagnostics...),
	}
	if !input.Policy.Enabled || billingMode == tariffmodel.DemandBillingNone {
		eval.Status = DemandStatusDisabled
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"DEMAND_POLICY_DISABLED", "Site demand policy is disabled or billing mode is NONE."})
		return eval
	}

	loc := resolveDemandLocation(input.Timezone, input.Twin)
	marginalRate := nonNegFiniteOrZero(tariffmodel.MarginalDemandRateAt(now.In(loc), input.Policy, input.TariffPeriods, input.HolidayDates))
	eval.MarginalDemandRatePerKW = round(marginalRate, 4)

	validForecasts, hasBreach, hasWarning := evaluateDemandForecastAlerts(now, loc, input, ceiling, &eval)
	validLive, liveSurge, tElapsed, overshootKW := evaluateDemandLiveBucket(input.CurrentBucket, ceiling, marginalRate, &eval)
	switch {
	case liveSurge:
		eval.Status = DemandStatusLiveSurgeImminent
	case hasBreach:
		eval.Status = DemandStatusForecastBreach
	case hasWarning:
		eval.Status = DemandStatusForecastWarning
	case !validLive && validForecasts == 0:
		eval.Status = DemandStatusInsufficientData
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"INSUFFICIENT_DEMAND_DATA", "Neither valid live bucket samples nor 24h SITE_LOAD forecast points are available."})
	}
	mode := strings.ToUpper(strings.TrimSpace(input.SiteControlMode))
	if mode == "" && input.Twin != nil {
		mode = strings.ToUpper(strings.TrimSpace(input.Twin.SiteControlMode))
	}
	if mode != "" && mode != SiteControlModeRemoteAuto {
		eval.SuppressedReason = mode
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"CONTROL_MODE_SUPPRESSED", fmt.Sprintf("Action emission suppressed because site control mode is %s.", mode)})
		return eval
	}
	if caps.Actuation == planttwin.ActuationReadOnly || input.Twin == nil {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"READ_ONLY_SITE_NO_ACTUATION", "Site actuation tier is READ_ONLY; diagnostic evaluation only."})
		return eval
	}

	remFrac := 0.0
	if validLive {
		remFrac = math.Min(1, math.Max(0, (defaultDemandBucketMinutes-tElapsed)/defaultDemandBucketMinutes))
	}
	maxAge := input.MaxTelemetryAge
	if maxAge <= 0 {
		maxAge = DefaultMaxTelemetryAge
	}
	zoneP80, hasZoneMargin := computeFreshZoneTempP80(input.ZoneTemps, now, maxAge)
	comfortMax := input.ComfortMaxTempC
	if !finite(comfortMax) || comfortMax <= 0 {
		comfortMax = defaultDemandComfortMaxC
	}
	minRun := input.MinChillerRunDuration
	if minRun <= 0 {
		minRun = DefaultMinChillerRunDuration
	}
	dc := demandEvalCtx{
		now: now, input: input, caps: caps, ceiling: ceiling,
		marginalRate: marginalRate, remainingFrac: remFrac, overshootKW: overshootKW,
		liveSurge: liveSurge, hasBreach: hasBreach, hasWarning: hasWarning,
		hasZoneMargin: hasZoneMargin, zoneMarginK: comfortMax - zoneP80, minRunDur: minRun,
	}
	if caps.Actuation == planttwin.ActuationRelayStagingOnly {
		evaluateRelayDemandActions(dc, &eval)
	} else if caps.Actuation == planttwin.ActuationContinuousModulation {
		evaluateContinuousDemandActions(dc, &eval)
	}
	return eval
}

func evaluateDemandForecastAlerts(now time.Time, loc *time.Location, input DemandShavingInput, ceiling tariffmodel.EffectiveDemandCeiling, eval *DemandShavingEvaluation) (int, bool, bool) {
	horizonEnd := now.Add(defaultDemandForecastHorizon)
	validCount, hasBreach, hasWarning := 0, false, false
	for _, pt := range input.ForecastPoints {
		ts := pt.ForecastFor.UTC()
		if !ts.After(now) || ts.After(horizonEnd) || !finite(pt.LoadKW) || pt.LoadKW < 0 || strings.EqualFold(strings.TrimSpace(pt.Quality), "INVALID") {
			continue
		}
		validCount++
		ptRate := nonNegFiniteOrZero(tariffmodel.MarginalDemandRateAt(ts.In(loc), input.Policy, input.TariffPeriods, input.HolidayDates))
		if ptRate <= 0 {
			continue
		}
		if ceiling.EffectiveCeilingKW > 0 && pt.LoadKW > ceiling.EffectiveCeilingKW {
			hasBreach = true
			eval.ForecastAlerts = append(eval.ForecastAlerts, DemandForecastAlert{ts, round(pt.LoadKW, 2), DemandStatusForecastBreach, round(pt.LoadKW-ceiling.EffectiveCeilingKW, 2), round(ptRate, 4)})
		} else if ceiling.WarningThresholdKW > 0 && pt.LoadKW >= ceiling.WarningThresholdKW {
			hasWarning = true
			eval.ForecastAlerts = append(eval.ForecastAlerts, DemandForecastAlert{ts, round(pt.LoadKW, 2), DemandStatusForecastWarning, 0, round(ptRate, 4)})
		}
	}
	sort.Slice(eval.ForecastAlerts, func(i, j int) bool {
		return eval.ForecastAlerts[i].ForecastFor.Before(eval.ForecastAlerts[j].ForecastFor)
	})
	return validCount, hasBreach, hasWarning
}

func evaluateDemandLiveBucket(bucket *DemandBucketEvidence, ceiling tariffmodel.EffectiveDemandCeiling, marginalRate float64, eval *DemandShavingEvaluation) (bool, bool, float64, float64) {
	if bucket == nil || bucket.SampleCount <= 0 || bucket.BucketStart.IsZero() ||
		!finite(bucket.ElapsedMinutes) || !finite(bucket.ElapsedAvgKW) || !finite(bucket.LivePowerKW) ||
		bucket.ElapsedAvgKW < 0 || bucket.LivePowerKW < 0 || bucket.ElapsedMinutes < 0 || bucket.ElapsedMinutes > defaultDemandBucketMinutes {
		return false, false, 0, 0
	}
	bs, t := bucket.BucketStart.UTC(), bucket.ElapsedMinutes
	eval.CurrentBucketStart, eval.ElapsedMinutes = &bs, float64Ptr(round(t, 2))
	eval.ElapsedAvgKW, eval.LivePowerKW = float64Ptr(round(bucket.ElapsedAvgKW, 2)), float64Ptr(round(bucket.LivePowerKW, 2))
	if t < defaultDemandSurgeMinElapsedMinutes || t > defaultDemandSurgeMaxElapsedMinutes {
		return true, false, t, 0
	}
	projected := (t*bucket.ElapsedAvgKW + (defaultDemandBucketMinutes-t)*bucket.LivePowerKW) / defaultDemandBucketMinutes
	eval.ProjectedDemandKW = float64Ptr(round(projected, 2))
	if ceiling.EffectiveCeilingKW <= 0 || marginalRate <= 0 {
		return true, false, t, 0
	}
	targetRem := (defaultDemandBucketMinutes*ceiling.EffectiveCeilingKW - t*bucket.ElapsedAvgKW) / (defaultDemandBucketMinutes - t)
	eval.RequiredReductionKW = round(math.Max(0, bucket.LivePowerKW-targetRem), 2)
	return true, projected > ceiling.EffectiveCeilingKW, t, math.Max(0, projected-ceiling.EffectiveCeilingKW)
}

func evaluateRelayDemandActions(dc demandEvalCtx, eval *DemandShavingEvaluation) {
	liveElevated := eval.LivePowerKW != nil && dc.marginalRate > 0 && dc.ceiling.WarningThresholdKW > 0 && *eval.LivePowerKW >= dc.ceiling.WarningThresholdKW
	if (dc.liveSurge || dc.hasBreach || dc.hasWarning || liveElevated) && hasRecentChillerStart(dc.now, dc.input) {
		bs := dc.now.Truncate(15 * time.Minute)
		if eval.CurrentBucketStart != nil {
			bs = *eval.CurrentBucketStart
		}
		holdUntil := bs.Add(15 * time.Minute)
		eval.Actions = append(eval.Actions, DemandShavingAction{
			Kind: DemandActionStaggerChillerStart, Tier: 1, HoldUntil: &holdUntil,
			Rationale: fmt.Sprintf("Recent chiller start/surge detected; hold next chiller start until %s.", holdUntil.Format(time.RFC3339)),
		})
	}
	if eval.RequiredReductionKW > 0 && dc.marginalRate > 0 {
		tryAppendStageCapAction(dc, 1, dc.overshootKW, true, eval)
	}
}

func evaluateContinuousDemandActions(dc demandEvalCtx, eval *DemandShavingEvaluation) {
	if eval.RequiredReductionKW <= 0 || dc.marginalRate <= 0 {
		return
	}
	totalPower := dc.input.CurrentChillerPowerKW
	if !finite(totalPower) || totalPower <= 0 {
		totalPower = 0
		for _, ch := range dc.input.Chillers {
			if strings.EqualFold(strings.TrimSpace(ch.RunState), RunStateRunning) {
				totalPower += math.Max(0, nonNegFiniteOrZero(ch.PowerKW)-nonNegFiniteOrZero(ch.FeederAuxiliaryPowerKW))
			}
		}
	}
	if totalPower <= 0 {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"CHILLER_POWER_MISSING_FOR_TRIM", "No running chiller power available to size chilled-water setpoint trim."})
		return
	}
	if !dc.hasZoneMargin {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"ZONE_TEMP_MISSING_OR_STALE", "No fresh GOOD ZONE_TEMP observations available to verify comfort margin."})
		return
	}
	if dc.zoneMarginK < defaultDemandMinZoneMarginK {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"ZONE_MARGIN_INSUFFICIENT", fmt.Sprintf("Fresh zone temperature P80 margin %.2f K is below %.1f K safety floor.", dc.zoneMarginK, defaultDemandMinZoneMarginK)})
		return
	}
	maxRaise := defaultDemandSetpointTrimMaxK
	if dc.input.CurrentSupplyTempC != nil && dc.input.SupplyTempMaxC != nil && finite(*dc.input.CurrentSupplyTempC) && finite(*dc.input.SupplyTempMaxC) {
		maxRaise = math.Min(defaultDemandSetpointTrimMaxK, *dc.input.SupplyTempMaxC-*dc.input.CurrentSupplyTempC)
	}
	tier1MaxPowerRed, tier1EstPeakRed := 0.0, 0.0
	if maxRaise >= defaultDemandSetpointTrimMinK-1e-9 {
		neededDelta := eval.RequiredReductionKW / (totalPower * defaultDemandSetpointPowerFracPerK)
		trimDelta := math.Max(defaultDemandSetpointTrimMinK, math.Min(maxRaise, neededDelta))
		trimPowerRed := totalPower * defaultDemandSetpointPowerFracPerK * trimDelta
		tier1MaxPowerRed = totalPower * defaultDemandSetpointPowerFracPerK * maxRaise
		tier1EstPeakRed = trimPowerRed * dc.remainingFrac
		var targetSupply *float64
		if dc.input.CurrentSupplyTempC != nil && finite(*dc.input.CurrentSupplyTempC) {
			targetSupply = float64Ptr(round(*dc.input.CurrentSupplyTempC+trimDelta, 2))
		}
		eval.Actions = append(eval.Actions, DemandShavingAction{
			Kind: DemandActionSetpointTrim, Tier: 1,
			SuggestedCapability: string(commandmodel.CapabilitySetChilledWaterTemperatureSetpoint),
			SetpointDeltaC:      float64Ptr(round(trimDelta, 2)), TargetSupplyTempC: targetSupply,
			PowerReductionKW:              round(trimPowerRed, 2),
			EstimatedPeakReductionKW:      round(tier1EstPeakRed, 2),
			AvoidedMonthlyDemandChargeCNY: round(math.Min(tier1EstPeakRed, dc.overshootKW)*dc.marginalRate, 2),
			VFDTrimRecommended:            dc.input.SupportsVFDTrim || dc.caps.SupportsPumpVFDModulation || dc.caps.SupportsTowerFanModulation,
			Rationale:                     fmt.Sprintf("Raise CHW supply setpoint by +%.2f K (3.5%%/K) to trim %.1f kW.", trimDelta, trimPowerRed),
		})
	} else {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"SETPOINT_TRIM_HEADROOM_INSUFFICIENT", fmt.Sprintf("Available CHW supply setpoint headroom %.2f K is below %.1f K minimum.", maxRaise, defaultDemandSetpointTrimMinK)})
	}
	if tier1MaxPowerRed < eval.RequiredReductionKW {
		tryAppendStageCapAction(dc, 2, math.Max(0, dc.overshootKW-tier1EstPeakRed), false, eval)
	}
}

func tryAppendStageCapAction(dc demandEvalCtx, tier int, overshootKW float64, allowPreClose bool, eval *DemandShavingEvaluation) {
	runningCount := 0
	for _, ch := range dc.input.Chillers {
		if strings.EqualFold(strings.TrimSpace(ch.RunState), RunStateRunning) {
			runningCount++
		}
	}
	isPreClose := allowPreClose && dc.input.ScheduleEval != nil && dc.input.ScheduleEval.MinutesUntilClose != nil &&
		*dc.input.ScheduleEval.MinutesUntilClose > 0 && *dc.input.ScheduleEval.MinutesUntilClose <= defaultDemandPreCloseHorizonMinutes
	if runningCount < 2 && !(isPreClose && runningCount >= 1) {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"DEMAND_STAGE_CAP_MIN_CHILLERS", fmt.Sprintf("Only %d running chiller(s); stage cap requires >= 2 running chillers.", runningCount)})
		return
	}
	if !dc.hasZoneMargin {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"ZONE_TEMP_MISSING_OR_STALE", "No fresh GOOD ZONE_TEMP observations available to verify comfort margin."})
		return
	}
	reqMargin := defaultDemandMinZoneMarginK
	if runningCount < 2 && isPreClose {
		reqMargin = defaultDemandPreCloseZoneMarginK
	}
	if dc.zoneMarginK < reqMargin {
		eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"ZONE_MARGIN_INSUFFICIENT", fmt.Sprintf("Zone P80 margin %.2f K is below required %.1f K.", dc.zoneMarginK, reqMargin)})
		return
	}
	// Check chiller stop candidates, COP ranking, and emit DEMAND_STAGE_CAP.
	candidates := selectStageCapCandidates(dc.now, dc.input.Chillers, dc.input.Twin, dc.minRunDur, eval)
	if len(candidates) == 0 {
		return
	}
	chosen := candidates[0]
	estPeakRed := chosen.netPowerKW * dc.remainingFrac
	eval.Actions = append(eval.Actions, DemandShavingAction{
		Kind: DemandActionStageCap, Tier: tier, TargetAssetID: chosen.state.AssetID, TargetAssetCode: chosen.state.AssetCode,
		TargetAssetName: chosen.state.AssetName, SuggestedCapability: SuggestedCapabilityStop, SuggestedCommandPointID: chosen.stopPoint,
		PowerReductionKW: round(chosen.netPowerKW, 2), EstimatedPeakReductionKW: round(estPeakRed, 2),
		AvoidedMonthlyDemandChargeCNY: round(math.Min(estPeakRed, overshootKW)*dc.marginalRate, 2),
		Rationale:                     fmt.Sprintf("Stage down %s via chiller-only %s (net %.1f kW after %.1f kW feeder aux, %.2f K margin).", firstNonEmptyString(chosen.state.AssetCode, chosen.state.AssetName, chosen.state.AssetID), SuggestedCapabilityStop, chosen.netPowerKW, math.Max(0, chosen.state.PowerKW-chosen.netPowerKW), dc.zoneMarginK),
	})
}

func selectStageCapCandidates(now time.Time, chillers []DemandChillerState, twin *planttwin.SiteTwin, minRunDur time.Duration, eval *DemandShavingEvaluation) []chillerStopCandidate {
	candidates, anyHasCOP := make([]chillerStopCandidate, 0, len(chillers)), false
	for _, ch := range chillers {
		lockMode := strings.ToUpper(strings.TrimSpace(ch.LockMode))
		if !strings.EqualFold(strings.TrimSpace(ch.RunState), RunStateRunning) || (lockMode != "" && lockMode != AssetControlLockUnlocked) {
			continue
		}
		if ch.RunningSince != nil && (ch.RunningSince.IsZero() || ch.RunningSince.After(now) || now.Sub(ch.RunningSince.UTC()) < minRunDur) {
			continue
		}
		netPower := math.Max(0, nonNegFiniteOrZero(ch.PowerKW)-nonNegFiniteOrZero(ch.FeederAuxiliaryPowerKW))
		if netPower <= 0 {
			continue
		}
		hasStop, hasStopSeq, stopPointID := resolveChillerStopCapability(ch, twin)
		if !hasStop {
			if hasStopSeq {
				eval.Diagnostics = append(eval.Diagnostics, DemandShavingDiagnostic{"DEMAND_STAGE_CAP_STOP_SEQUENCE_SKIPPED", fmt.Sprintf("Skipped %s: only STOP_UNIT_SEQUENCE registered; refusing pump-disrupting demand stop.", firstNonEmptyString(ch.AssetCode, ch.AssetName, ch.AssetID))})
			}
			continue
		}
		effCOP, hasCOP := 0.0, false
		if ch.MarginalCOP != nil && finite(*ch.MarginalCOP) && *ch.MarginalCOP > 0 {
			effCOP, hasCOP = *ch.MarginalCOP, true
		} else if ch.COP != nil && finite(*ch.COP) && *ch.COP > 0 {
			effCOP, hasCOP = *ch.COP, true
		}
		anyHasCOP = anyHasCOP || hasCOP
		candidates = append(candidates, chillerStopCandidate{ch, netPower, effCOP, hasCOP, stopPointID})
	}
	sort.Slice(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if anyHasCOP && a.hasCOP != b.hasCOP {
			return a.hasCOP
		}
		if anyHasCOP && a.hasCOP && math.Abs(a.effCOP-b.effCOP) > 1e-6 {
			return a.effCOP < b.effCOP
		}
		if math.Abs(a.netPowerKW-b.netPowerKW) > 1e-6 {
			return a.netPowerKW > b.netPowerKW
		}
		return a.state.AssetCode < b.state.AssetCode || (a.state.AssetCode == b.state.AssetCode && a.state.AssetID < b.state.AssetID)
	})
	return candidates
}

func resolveChillerStopCapability(ch DemandChillerState, twin *planttwin.SiteTwin) (bool, bool, string) {
	hasStop, hasStopSeq, stopPointID := false, false, ""
	reg := func(c, pid string) {
		switch strings.ToUpper(strings.TrimSpace(c)) {
		case SuggestedCapabilityStop:
			hasStop = true
			if stopPointID == "" && strings.TrimSpace(pid) != "" {
				stopPointID = strings.TrimSpace(pid)
			}
		case SuggestedCapabilityStopUnitSequence:
			hasStopSeq = true
		}
	}
	for _, c := range ch.CommandCapabilities {
		reg(c, "")
	}
	for c, pid := range ch.CommandPointIDs {
		reg(c, pid)
	}
	if twin != nil {
		for _, pt := range twin.CommandRoutesForAsset(ch.AssetID) {
			if pt.Writable {
				reg(parseCommandPointCapability(pt.SourceMetadata, pt.PointCode), pt.PointID)
			}
		}
	}
	return hasStop, hasStopSeq, stopPointID
}

func hasRecentChillerStart(now time.Time, input DemandShavingInput) bool {
	mins := input.Policy.StaggerStartIntervalMinutes
	if mins <= 0 {
		mins = defaultDemandStaggerIntervalMinutes
	}
	window := time.Duration(mins) * time.Minute
	within := func(t *time.Time) bool { return t != nil && !t.IsZero() && !t.After(now) && now.Sub(t.UTC()) <= window }
	if within(input.RecentChillerStartAt) {
		return true
	}
	for _, ch := range input.Chillers {
		if ch.SurgedRecently || within(ch.LastStartedAt) || within(ch.RunningSince) {
			return true
		}
	}
	return false
}
func computeFreshZoneTempP80(samples []DemandZoneTempSample, now time.Time, maxAge time.Duration) (float64, bool) {
	vals := make([]float64, 0, len(samples))
	for _, s := range samples {
		if ok, _ := isFreshGoodObservation(s.Quality, s.SampledAt, now, maxAge); ok && finite(s.ValueC) {
			vals = append(vals, s.ValueC)
		}
	}
	if len(vals) == 0 {
		return 0, false
	}
	sort.Float64s(vals)
	return vals[min(len(vals)-1, max(0, int(math.Ceil(0.8*float64(len(vals))))-1))], true
}

func resolveDemandLocation(tz string, twin *planttwin.SiteTwin) *time.Location {
	if clean := strings.TrimSpace(tz); clean != "" {
		if loc, err := time.LoadLocation(clean); err == nil {
			return loc
		}
	}
	if twin != nil {
		if loc, err := time.LoadLocation(strings.TrimSpace(twin.Timezone)); err == nil && strings.TrimSpace(twin.Timezone) != "" {
			return loc
		}
	}
	return time.UTC
}
func nonNegFiniteOrZero(v float64) float64 {
	if !finite(v) || v < 0 {
		return 0
	}
	return v
}
