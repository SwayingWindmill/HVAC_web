package fdd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/intelligencemodel"
	"github.com/quanlaihe/hvac-web/libs/measurement"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/schedulerjob"
)

const (
	// StoppedBranchBypassRuleCode diagnoses bypass mixing through stopped unisolated parallel chillers.
	StoppedBranchBypassRuleCode     = "STOPPED_BRANCH_BYPASS_MIXING"
	DefaultBypassRuleRevisionID     = "stopped-branch-bypass-default-v1"
	DefaultBypassWindowMinutes      = 30
	DefaultMinimumBypassRatio       = 0.12
	DefaultMinimumMixingSpreadK     = 0.6
	DefaultMinimumEvapReturnSpreadK = 1.5
	DefaultValveRetrofitCostCNY     = 4500.0
	DefaultAnnualOperatingHours     = 2400.0
	DefaultElectricityRateCNYPerKWh = 0.78
	defaultBypassSensorAccuracyK    = 0.21
	chillerLiftPenaltyPerK          = 0.025
	fallbackPumpShareOfLoad         = 0.025
	fallbackPumpRatedLoadFactor     = 0.75
	fallbackChillerCOP              = 4.0
	maxBypassRuleParamBytes         = 4096

	StatusNotApplicable = "NOT_APPLICABLE"
	statusBypass        = "BYPASS"
)

// BypassMixingParameters holds detection thresholds and valve-retrofit payback assumptions.
type BypassMixingParameters struct {
	MinimumBypassRatio       float64 `json:"minimumBypassRatio"`
	MinimumMixingSpreadK     float64 `json:"minimumMixingSpreadK"`
	MinimumEvapReturnSpreadK float64 `json:"minimumEvapReturnSpreadK"`
	ValveRetrofitCostCNY     float64 `json:"valveRetrofitCostCny"`
	AnnualOperatingHours     float64 `json:"annualOperatingHours"`
	ElectricityRateCNYPerKWh float64 `json:"electricityRateCnyPerKwh"`
	SensorAccuracyK          float64 `json:"sensorAccuracyK"`
}

// BypassMixingRuleRevision describes either a tenant rule revision or built-in defaults.
type BypassMixingRuleRevision struct {
	ID             string                 `json:"revisionId"`
	Revision       int                    `json:"revision"`
	WindowMinutes  int                    `json:"windowMinutes"`
	OperatingGates OperatingGates         `json:"operatingGates"`
	Parameters     BypassMixingParameters `json:"parameters"`
	EffectiveFrom  time.Time              `json:"effectiveFrom,omitempty"`
}

// BypassMixingDetail aliases the typed diagnostic detail persisted on FDDFinding.
type BypassMixingDetail = intelligencemodel.FDDDiagnosticDetail

// BypassMixingRequest asks FDD to evaluate stopped-branch bypass mixing for a Site.
type BypassMixingRequest struct {
	TenantID string    `json:"tenantId"`
	SiteID   string    `json:"siteId"`
	AssetID  string    `json:"assetId,omitempty"`
	At       time.Time `json:"at"`
}

// BypassMixingResult is the settled evaluation outcome for stopped-branch bypass mixing.
type BypassMixingResult struct {
	Status                string                        `json:"status"`
	Reason                string                        `json:"reason,omitempty"`
	Rule                  BypassMixingRuleRevision      `json:"rule"`
	Window                WindowAssessment              `json:"window"`
	UnisolatedBranchCount int                           `json:"unisolatedBranchCount"`
	Detail                *BypassMixingDetail           `json:"detail,omitempty"`
	Finding               *intelligencemodel.FDDFinding `json:"finding,omitempty"`
}

type bypassRuleStore interface {
	CurrentBypassRule(ctx context.Context, tenantID, siteID string, at time.Time) (BypassMixingRuleRevision, bool, error)
}
type bypassChiller struct {
	asset             GateAsset
	evapLeavingPoints []PointRef
}
type bypassLoopPlan struct {
	targetAssetID                           string
	supplyRefs, returnRefs, coolingLoadRefs []PointRef
	chillers                                []bypassChiller
	pumps                                   []GateAsset
	hasSemanticRoles                        bool
}
type bypassAccumulator struct {
	allRunningMinutes, unknownChillerMinutes, validEvapMinutes, validAlphaMinutes int
	runningSum, stoppedSum, alphaSum, spreadSum                                   float64
	evapSum, supplySum, returnSum                                                 float64
	chillerPowerSum, pumpPowerSum, coolingLoadSum                                 float64
	chillerPowerCount, pumpPowerCount, coolingLoadCount                           int
	evidenceIDs                                                                   []string
	seenEvidence                                                                  map[string]bool
}

// DefaultBypassMixingParameters returns default thresholds and economic payback assumptions.
func DefaultBypassMixingParameters() BypassMixingParameters {
	return BypassMixingParameters{
		MinimumBypassRatio: DefaultMinimumBypassRatio, MinimumMixingSpreadK: DefaultMinimumMixingSpreadK,
		MinimumEvapReturnSpreadK: DefaultMinimumEvapReturnSpreadK, ValveRetrofitCostCNY: DefaultValveRetrofitCostCNY,
		AnnualOperatingHours: DefaultAnnualOperatingHours, ElectricityRateCNYPerKWh: DefaultElectricityRateCNYPerKWh,
		SensorAccuracyK: defaultBypassSensorAccuracyK,
	}
}

// DefaultBypassMixingRule returns the built-in rule revision used when no tenant override exists.
func DefaultBypassMixingRule() BypassMixingRuleRevision {
	return BypassMixingRuleRevision{
		ID: DefaultBypassRuleRevisionID, WindowMinutes: DefaultBypassWindowMinutes,
		OperatingGates: OperatingGates{
			MinimumOperatingShare: 0.7, MinimumLowShare: 0.7, TemperatureHoldMinutes: 2, GateHoldMinutes: 10,
			ChillerRunning:          &ChillerRunningCondition{MinimumRatedPowerFraction: 0.1},
			LoadRatio:               &LoadRatioCondition{Minimum: 0.15},
			ChilledWaterPumpRunning: &PumpRunningCondition{},
		},
		Parameters: DefaultBypassMixingParameters(),
	}
}

// ParseBypassMixingParameters merges a JSON object onto default parameters strictly.
func ParseBypassMixingParameters(raw []byte) (BypassMixingParameters, error) {
	params, trimmed := DefaultBypassMixingParameters(), bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return params, nil
	}
	if len(trimmed) > maxBypassRuleParamBytes {
		return BypassMixingParameters{}, errors.New("bypass mixing rule parameters are too large")
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&params); err != nil {
		return BypassMixingParameters{}, fmt.Errorf("decode bypass mixing rule parameters: %w", err)
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return BypassMixingParameters{}, errors.New("bypass mixing rule parameters contain trailing JSON")
	}
	return params, params.Validate()
}

// Validate checks that every bypass parameter is finite and within physical bounds.
func (p BypassMixingParameters) Validate() error {
	switch {
	case !finite(p.MinimumBypassRatio) || p.MinimumBypassRatio <= 0 || p.MinimumBypassRatio >= 1:
		return errors.New("minimumBypassRatio must be in (0, 1)")
	case !finite(p.MinimumMixingSpreadK) || p.MinimumMixingSpreadK <= 0:
		return errors.New("minimumMixingSpreadK must be positive")
	case !finite(p.MinimumEvapReturnSpreadK) || p.MinimumEvapReturnSpreadK <= 0:
		return errors.New("minimumEvapReturnSpreadK must be positive")
	case !finite(p.ValveRetrofitCostCNY) || p.ValveRetrofitCostCNY < 0:
		return errors.New("valveRetrofitCostCny must be non-negative")
	case !finite(p.AnnualOperatingHours) || p.AnnualOperatingHours <= 0:
		return errors.New("annualOperatingHours must be positive")
	case !finite(p.ElectricityRateCNYPerKWh) || p.ElectricityRateCNYPerKWh < 0:
		return errors.New("electricityRateCnyPerKwh must be non-negative")
	case !finite(p.SensorAccuracyK) || p.SensorAccuracyK < 0:
		return errors.New("sensorAccuracyK must be non-negative")
	}
	return nil
}

// Validate ensures scope identifiers are valid UUIDs and evaluation time is present.
func (r BypassMixingRequest) Validate() error {
	if !uuidPattern.MatchString(r.TenantID) || !uuidPattern.MatchString(r.SiteID) || (r.AssetID != "" && !uuidPattern.MatchString(r.AssetID)) {
		return errors.New("tenantId, siteId and optional assetId must be UUIDs")
	}
	if r.At.IsZero() {
		return errors.New("evaluation time is required")
	}
	return nil
}

func (p bypassLoopPlan) pointRefs() []PointRef {
	seen, refs := make(map[PointRef]bool), []PointRef(nil)
	add := func(items []PointRef) {
		for _, ref := range items {
			if ref.DeviceID != "" && ref.Key != "" && !seen[ref] {
				seen[ref], refs = true, append(refs, ref)
			}
		}
	}
	add(p.supplyRefs)
	add(p.returnRefs)
	add(p.coolingLoadRefs)
	for _, ch := range p.chillers {
		add(effectivePowerPoints(ch.asset, p.hasSemanticRoles))
		add(effectiveRunStatePoints(ch.asset, p.hasSemanticRoles))
		add(ch.evapLeavingPoints)
	}
	for _, pump := range p.pumps {
		add(effectiveRunStatePoints(pump, p.hasSemanticRoles))
		add(effectivePowerPoints(pump, p.hasSemanticRoles))
	}
	sort.Slice(refs, func(i, j int) bool {
		if refs[i].DeviceID != refs[j].DeviceID {
			return refs[i].DeviceID < refs[j].DeviceID
		}
		return refs[i].Key < refs[j].Key
	})
	return refs
}

func (p bypassLoopPlan) deviceIDs() []string {
	seen, ids := make(map[string]bool), []string(nil)
	for _, ref := range p.pointRefs() {
		if !seen[ref.DeviceID] {
			seen[ref.DeviceID], ids = true, append(ids, ref.DeviceID)
		}
	}
	sort.Strings(ids)
	return ids
}

// EvaluateBypassMixing detects bypass mixing through stopped unisolated parallel chillers
// and estimates annual waste plus motorized butterfly-valve retrofit payback.
func (service *Service) EvaluateBypassMixing(ctx context.Context, req BypassMixingRequest) (BypassMixingResult, error) {
	if err := req.Validate(); err != nil {
		return BypassMixingResult{}, err
	}
	at := req.At.UTC()
	rule, err := service.loadBypassRule(ctx, req.TenantID, req.SiteID, at)
	if err != nil {
		return BypassMixingResult{}, err
	}
	twin, err := service.twins.LoadSiteTwin(ctx, planttwin.SiteScope{TenantID: req.TenantID, SiteID: req.SiteID}, at)
	if err != nil {
		return BypassMixingResult{}, fmt.Errorf("read the Site's semantic plant twin: %w", err)
	}
	caps := twin.DeriveCapabilities()
	if len(caps.UnisolatedParallelChillerIDs) < 2 {
		return BypassMixingResult{Status: StatusNotApplicable, Reason: "INSUFFICIENT_UNISOLATED_PARALLEL_CHILLERS", Rule: rule, UnisolatedBranchCount: len(caps.UnisolatedParallelChillerIDs)}, nil
	}
	to := at.Truncate(time.Minute)
	from := to.Add(-time.Duration(rule.WindowMinutes) * time.Minute)
	schedEval, err := evaluateTwinSchedule(twin, to)
	if err != nil {
		return BypassMixingResult{}, fmt.Errorf("evaluate operating schedule: %w", err)
	}
	if code, suppressed := scheduleSuppressionReason(schedEval); suppressed {
		baseRule := RuleRevision{WindowMinutes: rule.WindowMinutes, OperatingGates: rule.OperatingGates}
		return BypassMixingResult{Status: StatusNotOperating, Reason: code, Rule: rule, Window: suppressedWindowAssessment(baseRule, schedEval, code), UnisolatedBranchCount: len(caps.UnisolatedParallelChillerIDs)}, nil
	}
	plan, reason := resolveBypassLoopPlan(twin, caps.UnisolatedParallelChillerIDs, req.AssetID)
	if reason != "" {
		return BypassMixingResult{Status: StatusNotApplicable, Reason: reason, Rule: rule, UnisolatedBranchCount: len(plan.chillers)}, nil
	}
	hold := max(rule.OperatingGates.TemperatureHoldMinutes, rule.OperatingGates.GateHoldMinutes)
	samples, err := service.evidence.WindowSamples(ctx, WindowQuery{
		TenantID: req.TenantID, SiteID: req.SiteID, GateDeviceIDs: plan.deviceIDs(), Points: plan.pointRefs(),
		From: from.Add(-time.Duration(hold) * time.Minute), To: to,
	})
	if err != nil {
		return BypassMixingResult{}, fmt.Errorf("read bypass mixing evidence: %w", err)
	}
	window, detail, reason, evidenceIDs, confidence := assessBypassWindow(rule, plan, samples, from)
	if schedEval.OperatingState != planttwin.OperatingStateUnconfigured {
		window.ScheduleState = schedEval.OperatingState
		window.Gates = append(window.Gates, GateOutcome{Gate: OperatingScheduleGate, Applied: true, Bases: []string{schedEval.OperatingState}, PassedMinutes: rule.WindowMinutes})
	}
	result := BypassMixingResult{Status: window.Status, Reason: reason, Rule: rule, Window: window, UnisolatedBranchCount: len(plan.chillers), Detail: detail}
	if window.Status != statusBypass || detail == nil || len(evidenceIDs) == 0 {
		return result, nil
	}
	open, found, err := service.store.RecentFinding(ctx, req.TenantID, req.SiteID, plan.targetAssetID, StoppedBranchBypassRuleCode, rule.ID, to.Add(-findingRecurrence))
	if err != nil {
		return BypassMixingResult{}, fmt.Errorf("read recent FDD finding: %w", err)
	}
	if found {
		result.Status, result.Finding = "ONGOING", &open
		return result, nil
	}
	now := service.now().UTC()
	findingID, err := schedulerjob.UUIDv7(now)
	if err != nil {
		return BypassMixingResult{}, err
	}
	finding := intelligencemodel.FDDFinding{
		ID: findingID, TenantID: req.TenantID, SiteID: req.SiteID, AssetID: plan.targetAssetID,
		FindingType: StoppedBranchBypassRuleCode, EvaluationFrom: from, EvaluationTo: to,
		EvidenceIDs: evidenceIDs, RuleRevisionID: rule.ID, Confidence: confidence, CreatedAt: now,
		ObservedValue: detail.MeanBypassRatioPct, ThresholdValue: roundTo(rule.Parameters.MinimumBypassRatio*100, 2), ValueUnit: "%",
		DiagnosticDetail: detail,
	}
	if err = service.store.InsertFinding(ctx, finding); err != nil {
		return BypassMixingResult{}, fmt.Errorf("persist FDD finding: %w", err)
	}
	result.Status, result.Finding = "FINDING", &finding
	return result, nil
}

func (service *Service) loadBypassRule(ctx context.Context, tenantID, siteID string, at time.Time) (BypassMixingRuleRevision, error) {
	reader, ok := service.store.(bypassRuleStore)
	if !ok {
		return DefaultBypassMixingRule(), nil
	}
	rule, _, err := reader.CurrentBypassRule(ctx, tenantID, siteID, at)
	if err != nil {
		return BypassMixingRuleRevision{}, fmt.Errorf("read bypass mixing rule: %w", err)
	}
	return rule, nil
}

func resolveBypassLoopPlan(twin planttwin.SiteTwin, unisolatedIDs []string, requestedAssetID string) (bypassLoopPlan, string) {
	unisolatedSet := make(map[string]bool, len(unisolatedIDs))
	for _, id := range unisolatedIDs {
		unisolatedSet[strings.ToLower(strings.TrimSpace(id))] = true
	}
	seedAssetID := requestedAssetID
	if seedAssetID == "" {
		seedAssetID = unisolatedIDs[0]
	}
	loopAssetID, loopChillers, pumps := discoverLoopEquipment(twin, seedAssetID)
	hasSemanticRoles := siteHasSemanticRoles(twin)
	var filtered []planttwin.PlantUnit
	for _, unit := range loopChillers {
		if unisolatedSet[strings.ToLower(strings.TrimSpace(unit.AssetID))] {
			filtered = append(filtered, unit)
		}
	}
	sort.Slice(filtered, func(i, j int) bool { return filtered[i].AssetID < filtered[j].AssetID })
	if len(filtered) < 2 {
		return bypassLoopPlan{}, "INSUFFICIENT_UNISOLATED_PARALLEL_CHILLERS"
	}
	targetAssetID := loopAssetID
	if unit, ok := twin.UnitByID(loopAssetID); !ok || !isLoopAssetType(unit.AssetType) {
		targetAssetID = filtered[0].AssetID
	}
	gateChillers, hasEvap := gateAssetsFromUnits(twin, filtered, hasSemanticRoles), false
	chillers := make([]bypassChiller, len(filtered))
	for i, unit := range filtered {
		evap := pointRefsFromBindings(twin.ResolveAssetPoints(unit.AssetID, planttwin.RoleCHWLeavingTemp))
		hasEvap = hasEvap || len(evap) > 0
		chillers[i] = bypassChiller{asset: gateChillers[i], evapLeavingPoints: evap}
	}
	plan := bypassLoopPlan{
		targetAssetID: targetAssetID, chillers: chillers, pumps: gateAssetsFromUnits(twin, pumps, hasSemanticRoles), hasSemanticRoles: hasSemanticRoles,
		supplyRefs:      resolveLoopSignal(twin, targetAssetID, requestedAssetID, "", planttwin.RoleSupplyWaterTemp, hasSemanticRoles),
		returnRefs:      resolveLoopSignal(twin, targetAssetID, requestedAssetID, "", planttwin.RoleReturnWaterTemp, hasSemanticRoles),
		coolingLoadRefs: resolveLoopSignal(twin, targetAssetID, requestedAssetID, "", planttwin.RoleCoolingLoad, hasSemanticRoles),
	}
	if len(plan.supplyRefs) == 0 || len(plan.returnRefs) == 0 {
		return plan, "MISSING_LOOP_TEMPERATURES"
	}
	if !hasEvap {
		return plan, "MISSING_EVAP_LEAVING_TEMP"
	}
	return plan, ""
}

func (a *bypassAccumulator) addEvidence(id string) {
	if id != "" && !a.seenEvidence[id] {
		a.seenEvidence[id], a.evidenceIDs = true, append(a.evidenceIDs, id)
	}
}

func assessBypassWindow(rule BypassMixingRuleRevision, plan bypassLoopPlan, samples []Sample, from time.Time) (WindowAssessment, *BypassMixingDetail, string, []string, float64) {
	if rule.WindowMinutes <= 0 {
		return WindowAssessment{Minutes: rule.WindowMinutes, Status: StatusNotApplicable}, nil, "INVALID_WINDOW", nil, 0
	}
	gates, params, index := rule.OperatingGates, rule.Parameters, series{}
	if gates.ChillerRunning == nil {
		gates.ChillerRunning = &ChillerRunningCondition{MinimumRatedPowerFraction: 0.1}
	}
	for _, sample := range samples {
		key := sample.DeviceID + "\x00" + sample.Key
		index[key] = append(index[key], sample)
	}
	for key := range index {
		sort.Slice(index[key], func(i, j int) bool { return index[key][i].Minute.Before(index[key][j].Minute) })
	}
	sensorAcc := params.SensorAccuracyK
	if sensorAcc <= 0 {
		sensorAcc = defaultBypassSensorAccuracyK
	}
	uncertaintySpreadK := measurement.DeltaTAccuracyK(sensorAcc, sensorAcc)
	spreadThreshold := math.Max(params.MinimumMixingSpreadK, uncertaintySpreadK)
	mappedPumps, ratedPumpTotal := mappedAssets(plan.pumps, plan.hasSemanticRoles), 0.0
	for _, pump := range plan.pumps {
		ratedPumpTotal += pump.RatedPowerKW
	}
	gateChillers := make([]GateAsset, len(plan.chillers))
	for i, ch := range plan.chillers {
		gateChillers[i] = ch.asset
	}
	pumpGateApplied := gates.ChilledWaterPumpRunning != nil && len(mappedPumps) > 0
	loadGateApplied := gates.LoadRatio != nil && allRated(gateChillers) && index.hasAnySeries(plan.coolingLoadRefs)
	window, acc := WindowAssessment{Minutes: rule.WindowMinutes}, bypassAccumulator{seenEvidence: make(map[string]bool)}
	chillerOutcome := GateOutcome{Gate: ChillerRunningGate, Applied: true}
	pumpOutcome := GateOutcome{Gate: ChilledWaterPumpRunningGate, Applied: pumpGateApplied}
	if !pumpGateApplied {
		pumpOutcome.SkippedReason = SkippedNoPumpMapped
	}
	loadOutcome := GateOutcome{Gate: LoadRatioGate, Applied: loadGateApplied}
	if !loadGateApplied {
		loadOutcome.SkippedReason = SkippedNotInRule
		if gates.LoadRatio != nil && !allRated(gateChillers) {
			loadOutcome.SkippedReason = SkippedNoRatedCapacity
		} else if gates.LoadRatio != nil {
			loadOutcome.SkippedReason = SkippedNoCoolingLoad
		}
	}
	for offset := 0; offset < rule.WindowMinutes; offset++ {
		minute := from.Add(time.Duration(offset) * time.Minute)
		sup, hasSup := index.atAny(plan.supplyRefs, minute, gates.TemperatureHoldMinutes, validTemperature)
		ret, hasRet := index.atAny(plan.returnRefs, minute, gates.TemperatureHoldMinutes, validTemperature)
		if !hasSup || !hasRet {
			continue
		}
		window.TemperatureMinutes++
		running, stoppedCount, unknownCount, runningCap, chPower, hasChPower := scanBypassChillers(index, plan.chillers, minute, gates, plan.hasSemanticRoles)
		if len(running) > 0 {
			chillerOutcome.PassedMinutes++
		}
		if len(running) == 0 {
			if unknownCount > 0 {
				acc.unknownChillerMinutes++
			}
			continue
		}
		if stoppedCount == 0 {
			if unknownCount > 0 {
				acc.unknownChillerMinutes++
			} else {
				acc.allRunningMinutes++
			}
			continue
		}
		pumpOn, pumpPower, hasPumpPower := scanBypassPumps(index, mappedPumps, minute, gates, plan.hasSemanticRoles)
		if pumpGateApplied {
			if !pumpOn {
				continue
			}
			pumpOutcome.PassedMinutes++
		}
		loadSample, hasLoad := index.atAny(plan.coolingLoadRefs, minute, gates.GateHoldMinutes, validKilowatts)
		if loadGateApplied {
			if !hasLoad || runningCap <= 0 || loadSample.Number/runningCap < gates.LoadRatio.Minimum {
				continue
			}
			loadOutcome.PassedMinutes++
		}
		evapSum, evapSamples := 0.0, []Sample(nil)
		for _, ch := range running {
			if evap, ok := index.atAny(ch.evapLeavingPoints, minute, gates.TemperatureHoldMinutes, validTemperature); ok {
				evapSum, evapSamples = evapSum+evap.Number, append(evapSamples, evap)
			}
		}
		if len(evapSamples) == 0 {
			continue
		}
		evapLeave := evapSum / float64(len(evapSamples))
		denom, spread := ret.Number-evapLeave, sup.Number-evapLeave
		acc.validEvapMinutes, window.OperatingMinutes = acc.validEvapMinutes+1, window.OperatingMinutes+1
		acc.runningSum, acc.stoppedSum = acc.runningSum+float64(len(running)), acc.stoppedSum+float64(stoppedCount)
		alpha := spread / denom
		if denom < params.MinimumEvapReturnSpreadK || !finite(alpha) || alpha <= 0 || alpha >= 1 {
			continue
		}
		acc.validAlphaMinutes, acc.alphaSum = acc.validAlphaMinutes+1, acc.alphaSum+alpha
		acc.evapSum, acc.supplySum, acc.returnSum, acc.spreadSum = acc.evapSum+evapLeave, acc.supplySum+sup.Number, acc.returnSum+ret.Number, acc.spreadSum+spread
		if hasChPower {
			acc.chillerPowerSum, acc.chillerPowerCount = acc.chillerPowerSum+chPower, acc.chillerPowerCount+1
		}
		if hasPumpPower {
			acc.pumpPowerSum, acc.pumpPowerCount = acc.pumpPowerSum+pumpPower, acc.pumpPowerCount+1
		}
		if hasLoad {
			acc.coolingLoadSum, acc.coolingLoadCount = acc.coolingLoadSum+loadSample.Number, acc.coolingLoadCount+1
		}
		if spread >= spreadThreshold && alpha >= params.MinimumBypassRatio {
			window.LowMinutes++
			acc.addEvidence(sup.ObservationID)
			acc.addEvidence(ret.ObservationID)
			for _, evap := range evapSamples {
				acc.addEvidence(evap.ObservationID)
			}
		}
	}
	window.Gates = []GateOutcome{chillerOutcome, loadOutcome, pumpOutcome}
	window.OperatingShare = float64(window.OperatingMinutes) / float64(rule.WindowMinutes)
	if window.OperatingMinutes == 0 {
		switch {
		case acc.allRunningMinutes > 0:
			window.Status = StatusClear
			return window, nil, "ALL_CHILLERS_RUNNING", nil, 0
		case acc.unknownChillerMinutes > 0:
			window.Status = StatusNotApplicable
			return window, nil, "CHILLER_STATE_UNKNOWN", nil, 0
		case window.TemperatureMinutes == 0 || acc.validEvapMinutes == 0:
			window.Status = StatusNotApplicable
			return window, nil, "MISSING_BYPASS_EVIDENCE", nil, 0
		default:
			window.Status = StatusNotOperating
			return window, nil, "NO_PARTIAL_OPERATION", nil, 0
		}
	}
	detail, meanAlpha := buildBypassDetail(acc, params, float64(window.OperatingMinutes), len(plan.chillers), ratedPumpTotal, uncertaintySpreadK)
	window.LowShare = float64(window.LowMinutes) / float64(window.OperatingMinutes)
	window.MeanDeltaTC = detail.MeanHeaderReturnTempC - detail.MeanHeaderSupplyTempC
	if window.OperatingShare < gates.MinimumOperatingShare {
		window.Status = StatusNotOperating
		return window, detail, "INSUFFICIENT_OPERATING_SHARE", nil, 0
	}
	if window.LowShare < gates.MinimumLowShare {
		window.Status = StatusClear
		return window, detail, "", nil, 0
	}
	window.Status = statusBypass
	excess := math.Max(0, (meanAlpha-params.MinimumBypassRatio)/math.Max(params.MinimumBypassRatio, 0.05))
	return window, detail, "", acc.evidenceIDs, math.Min(0.99, 0.5+0.5*math.Min(1.0, excess))
}

func scanBypassChillers(index series, chillers []bypassChiller, minute time.Time, gates OperatingGates, resolvedByTwin bool) ([]bypassChiller, int, int, float64, float64, bool) {
	var running []bypassChiller
	var stopped, unknown int
	var capacity, power float64
	var hasPower bool
	for _, ch := range chillers {
		on, basis := chillerRunning(index, ch.asset, minute, gates, resolvedByTwin)
		if on {
			running, capacity = append(running, ch), capacity+ch.asset.RatedCapacityKW
			if pwr, ok := index.atAny(effectivePowerPoints(ch.asset, resolvedByTwin), minute, gates.GateHoldMinutes, validKilowatts); ok {
				power, hasPower = power+pwr.Number, true
			}
		} else if basis != "" {
			stopped++
		} else {
			unknown++
		}
	}
	return running, stopped, unknown, capacity, power, hasPower
}

func scanBypassPumps(index series, pumps []GateAsset, minute time.Time, gates OperatingGates, resolvedByTwin bool) (bool, float64, bool) {
	var on, hasPower bool
	var power float64
	for _, pump := range pumps {
		if pumpRunning(index, pump, minute, gates, resolvedByTwin) {
			on = true
			if pwr, ok := index.atAny(effectivePowerPoints(pump, resolvedByTwin), minute, gates.GateHoldMinutes, validKilowatts); ok {
				power, hasPower = power+pwr.Number, true
			}
		}
	}
	return on, power, hasPower
}

func buildBypassDetail(acc bypassAccumulator, params BypassMixingParameters, n float64, branchCount int, ratedPumpTotal, uncertaintySpreadK float64) (*BypassMixingDetail, float64) {
	meanOf := func(sum float64, count int) float64 {
		if count == 0 {
			return 0
		}
		return sum / float64(count)
	}
	meanAlpha, meanSpread := meanOf(acc.alphaSum, acc.validAlphaMinutes), meanOf(acc.spreadSum, acc.validAlphaMinutes)
	meanChillerKW, meanPumpKW, meanLoadKW := meanOf(acc.chillerPowerSum, acc.chillerPowerCount), meanOf(acc.pumpPowerSum, acc.pumpPowerCount), meanOf(acc.coolingLoadSum, acc.coolingLoadCount)
	var wastedPumpKW, liftPenaltyKW, paybackMonths float64
	switch {
	case meanPumpKW > 0:
		wastedPumpKW = meanPumpKW * meanAlpha
	case ratedPumpTotal > 0:
		wastedPumpKW = ratedPumpTotal * fallbackPumpRatedLoadFactor * meanAlpha
	case meanLoadKW > 0:
		wastedPumpKW = meanLoadKW * fallbackPumpShareOfLoad * meanAlpha
	}
	if meanSpread > 0 && meanChillerKW > 0 {
		liftPenaltyKW = meanChillerKW * chillerLiftPenaltyPerK * meanSpread
	} else if meanSpread > 0 && meanLoadKW > 0 {
		liftPenaltyKW = (meanLoadKW / fallbackChillerCOP) * chillerLiftPenaltyPerK * meanSpread
	}
	wastedPowerKW := wastedPumpKW + liftPenaltyKW
	annualWasteKWh := wastedPowerKW * params.AnnualOperatingHours
	annualWasteCNY := annualWasteKWh * params.ElectricityRateCNYPerKWh
	retrofitCostCNY := float64(branchCount) * params.ValveRetrofitCostCNY
	if annualWasteCNY > 0 {
		paybackMonths = retrofitCostCNY / (annualWasteCNY / 12.0)
	}
	return &BypassMixingDetail{
		MeanBypassRatioPct: roundTo(meanAlpha*100, 2), MeanMixingSpreadK: roundTo(meanSpread, 2),
		MeanEvapLeavingTempC: roundTo(meanOf(acc.evapSum, acc.validAlphaMinutes), 2), MeanHeaderSupplyTempC: roundTo(meanOf(acc.supplySum, acc.validAlphaMinutes), 2), MeanHeaderReturnTempC: roundTo(meanOf(acc.returnSum, acc.validAlphaMinutes), 2),
		UncertaintySpreadK: roundTo(uncertaintySpreadK, 3), RunningChillerCount: int(math.Round(acc.runningSum / n)), StoppedUnisolatedChillerCount: int(math.Round(acc.stoppedSum / n)),
		UnisolatedBranchCount: branchCount, WastedPumpPowerKW: roundTo(wastedPumpKW, 2), ChillerLiftPenaltyKW: roundTo(liftPenaltyKW, 2), WastedPowerKW: roundTo(wastedPowerKW, 2),
		EstimatedAnnualWasteKWh: roundTo(annualWasteKWh, 1), EstimatedAnnualWasteCNY: roundTo(annualWasteCNY, 2), EstimatedRetrofitCostCNY: roundTo(retrofitCostCNY, 2), StaticPaybackMonths: roundTo(paybackMonths, 1),
	}, meanAlpha
}

func roundTo(value float64, decimals int) float64 {
	if !finite(value) {
		return 0
	}
	factor := math.Pow(10, float64(decimals))
	return math.Round(value*factor) / factor
}
