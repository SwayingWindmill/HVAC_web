package optimization

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

func demandFloatPtr(v float64) *float64    { return &v }
func demandTimePtr(t time.Time) *time.Time { c := t.UTC(); return &c }

func makeDemandTwin(mode string, withContinuous bool, withZone bool, chStopCap map[string]commandmodel.Capability) *planttwin.SiteTwin {
	chC := "01a14000-4000-7000-8000-000000000005"
	chD := "01a14000-4000-7000-8000-000000000006"
	twin := planttwin.SiteTwin{
		Scope:           planttwin.SiteScope{TenantID: testTenant, SiteID: testSite},
		Timezone:        "Asia/Shanghai",
		SiteControlMode: mode,
		Units: []planttwin.PlantUnit{
			{AssetID: chC, AssetCode: "CH-C", AssetName: "Chiller C", AssetType: planttwin.AssetTypeChiller, FeederAuxiliaryPowerKW: 30, LockMode: AssetControlLockUnlocked},
			{AssetID: chD, AssetCode: "CH-D", AssetName: "Chiller D", AssetType: planttwin.AssetTypeChiller, FeederAuxiliaryPowerKW: 30, LockMode: AssetControlLockUnlocked},
		},
	}
	for assetID, capName := range chStopCap {
		meta, _ := json.Marshal(struct {
			Capability string `json:"capability"`
		}{Capability: string(capName)})
		twin.PointBindings = append(twin.PointBindings, planttwin.PointBinding{
			PointID: "pt-" + assetID + "-" + string(capName), DeviceID: "dev-" + assetID, PointCode: string(capName),
			PointType: planttwin.PointTypeCommand, Writable: true, SourceMetadata: meta,
			SubjectType: planttwin.SubjectTypeAsset, AssetID: assetID, BindingRole: planttwin.BindingControls,
		})
	}
	if withContinuous {
		meta, _ := json.Marshal(struct {
			Capability string `json:"capability"`
		}{Capability: string(commandmodel.CapabilitySetChilledWaterTemperatureSetpoint)})
		twin.PointBindings = append(twin.PointBindings, planttwin.PointBinding{
			PointID: "pt-sp", DeviceID: "dev-header", PointCode: "chw_setpoint",
			PointType: planttwin.PointTypeCommand, Writable: true, SourceMetadata: meta,
			SubjectType: planttwin.SubjectTypeAsset, AssetID: chC, BindingRole: planttwin.BindingControls,
		})
		vfdMeta, _ := json.Marshal(struct {
			Capability string `json:"capability"`
		}{Capability: string(commandmodel.CapabilitySetFrequency)})
		twin.Units = append(twin.Units, planttwin.PlantUnit{AssetID: "01a14000-4000-7000-8000-000000000010", AssetCode: "CHWP-1", AssetType: planttwin.AssetTypeChilledWaterPump, LockMode: AssetControlLockUnlocked})
		twin.PointBindings = append(twin.PointBindings, planttwin.PointBinding{
			PointID: "pt-vfd", DeviceID: "dev-pump", PointCode: "pump_freq",
			PointType: planttwin.PointTypeCommand, Writable: true, SourceMetadata: vfdMeta,
			SubjectType: planttwin.SubjectTypeAsset, AssetID: "01a14000-4000-7000-8000-000000000010", BindingRole: planttwin.BindingControls,
		})
	}
	if withZone {
		twin.PointBindings = append(twin.PointBindings, planttwin.PointBinding{
			PointID: "pt-zone", DeviceID: "dev-zone", PointCode: "zone_temp",
			PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeSpace, SemanticRole: planttwin.RoleZoneTemp,
		})
	}
	normalized, err := planttwin.NewSiteTwin(twin)
	if err != nil {
		panic(err)
	}
	return &normalized
}

func baseDemandPolicy(enabled bool, mode tariffmodel.DemandBillingMode, target float64) tariffmodel.SiteDemandPolicy {
	return tariffmodel.SiteDemandPolicy{
		Enabled: enabled, BillingMode: mode, MonthlyDemandRatePerKW: 40,
		TargetDemandKW: target, WarningShare: 0.9, StaggerStartIntervalMinutes: 15,
	}
}

func freshZoneTemps(now time.Time, values ...float64) []DemandZoneTempSample {
	out := make([]DemandZoneTempSample, 0, len(values))
	for i, v := range values {
		out = append(out, DemandZoneTempSample{PointID: "z" + string(rune('1'+i)), ValueC: v, Quality: "GOOD", SampledAt: now.Add(-time.Minute)})
	}
	return out
}

func assertClose(t *testing.T, label string, got, want, tol float64) {
	t.Helper()
	if math.Abs(got-want) > tol {
		t.Fatalf("%s = %.4f, want %.4f (tol %.4f)", label, got, want, tol)
	}
}

func TestDemandShavingDisabledAndNormal(t *testing.T) {
	now := time.Date(2026, 10, 29, 6, 6, 0, 0, time.UTC)
	contract := 350.0
	disabledPol := baseDemandPolicy(false, tariffmodel.DemandBillingMonthlyMaxKW, 300)
	disabledPol.ContractDemandKW = &contract
	eval := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: disabledPol, MonthMeteredPeakKW: 280,
		ForecastPoints: []DemandForecastPoint{{ForecastFor: now.Add(time.Hour), LoadKW: 500, Quality: "VALID"}},
		CurrentBucket:  &DemandBucketEvidence{BucketStart: now.Truncate(15 * time.Minute), ElapsedMinutes: 6, ElapsedAvgKW: 400, LivePowerKW: 450, SampleCount: 6},
	})
	if eval.Status != DemandStatusDisabled || eval.EffectiveCeilingKW != 300 || eval.WarningThresholdKW != 270 || len(eval.ForecastAlerts) != 0 || len(eval.Actions) != 0 {
		t.Fatalf("disabled eval unexpected: %+v", eval)
	}

	nonePol := baseDemandPolicy(true, tariffmodel.DemandBillingNone, 300)
	if res := EvaluateDemandShaving(DemandShavingInput{TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Policy: nonePol}); res.Status != DemandStatusDisabled {
		t.Fatalf("NONE mode status=%s, want DISABLED", res.Status)
	}

	normal := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy:         baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 300),
		ForecastPoints: []DemandForecastPoint{{ForecastFor: now.Add(time.Hour), LoadKW: 250, Quality: "VALID"}},
		CurrentBucket:  &DemandBucketEvidence{BucketStart: now.Truncate(15 * time.Minute), ElapsedMinutes: 6, ElapsedAvgKW: 220, LivePowerKW: 240, SampleCount: 6},
	})
	if normal.Status != DemandStatusNormal || normal.RequiredReductionKW != 0 {
		t.Fatalf("normal eval unexpected: %+v", normal)
	}

	insuff := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 300),
	})
	if insuff.Status != DemandStatusInsufficientData {
		t.Fatalf("insufficient data status=%s", insuff.Status)
	}
}

func TestDemandShavingForecastAlertsRespectMarginalRate(t *testing.T) {
	now := time.Date(2026, 10, 29, 0, 0, 0, 0, time.UTC) // 08:00 CST
	periods := []tariffmodel.Period{
		{Code: tariffmodel.PeriodValley, DayType: tariffmodel.DayTypeWeekday, StartMinute: 0, EndMinute: 480, DemandRatePerKW: 0},
		{Code: tariffmodel.PeriodPeak, DayType: tariffmodel.DayTypeWeekday, StartMinute: 480, EndMinute: 1080, DemandRatePerKW: 42},
	}
	pol := baseDemandPolicy(true, tariffmodel.DemandBillingTouPeriodMaxKW, 300)
	// +2h = 10:00 CST (PEAK warning 275), +4h = 12:00 CST (PEAK breach 330), +20h = 04:00 CST next day (VALLEY rate 0, ignored)
	pts := []DemandForecastPoint{
		{ForecastFor: now.Add(2 * time.Hour), LoadKW: 275, Quality: "VALID"},
		{ForecastFor: now.Add(4 * time.Hour), LoadKW: 330, Quality: "VALID"},
		{ForecastFor: now.Add(20 * time.Hour), LoadKW: 400, Quality: "VALID"},
	}
	eval := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: pol, TariffPeriods: periods, ForecastPoints: pts,
	})
	if eval.Status != DemandStatusForecastBreach || len(eval.ForecastAlerts) != 2 {
		t.Fatalf("forecast breach eval=%+v", eval)
	}
	if eval.ForecastAlerts[0].Severity != DemandStatusForecastWarning || eval.ForecastAlerts[1].Severity != DemandStatusForecastBreach || eval.ForecastAlerts[1].ExcessKW != 30 {
		t.Fatalf("unexpected alerts=%+v", eval.ForecastAlerts)
	}
	warnOnly := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: pol, TariffPeriods: periods, ForecastPoints: pts[:1],
	})
	if warnOnly.Status != DemandStatusForecastWarning {
		t.Fatalf("warning-only status=%s", warnOnly.Status)
	}
}

func TestDemandShavingRelayStagingAndSafety(t *testing.T) {
	now := time.Date(2026, 10, 29, 6, 5, 0, 0, time.UTC)
	bucketStart := now.Truncate(15 * time.Minute)
	chC := "01a14000-4000-7000-8000-000000000005"
	chD := "01a14000-4000-7000-8000-000000000006"

	// Relay site: C has STOP_UNIT_SEQUENCE only (must skip!), D has STOP (must choose!).
	twin := makeDemandTwin(SiteControlModeRemoteAuto, false, true, map[string]commandmodel.Capability{
		chC: commandmodel.CapabilityStopUnitSequence,
		chD: commandmodel.CapabilityStop,
	})
	eval := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 220), Twin: twin,
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 200, LivePowerKW: 260, SampleCount: 5},
		ZoneTemps:     freshZoneTemps(now, 24.5, 24.8, 25.0, 25.1, 25.2),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 170, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(3.1), RunningSince: demandTimePtr(now.Add(-2 * time.Hour)), LockMode: AssetControlLockUnlocked},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 90, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(4.2), RunningSince: demandTimePtr(now.Add(-10 * time.Minute)), LastStartedAt: demandTimePtr(now.Add(-10 * time.Minute)), LockMode: AssetControlLockUnlocked},
		},
	})
	// Projected = (5*200 + 10*260)/15 = 240 kW > 220 kW; requiredReduction = 260 - (15*220 - 5*200)/10 = 30 kW
	if eval.Status != DemandStatusLiveSurgeImminent {
		t.Fatalf("status=%s, want LIVE_SURGE_IMMINENT", eval.Status)
	}
	assertClose(t, "projectedDemandKw", *eval.ProjectedDemandKW, 240, 0.05)
	assertClose(t, "requiredReductionKw", eval.RequiredReductionKW, 30, 0.05)
	if len(eval.Actions) != 1 || eval.Actions[0].Kind != DemandActionStaggerChillerStart {
		t.Fatalf("expected only STAGGER_CHILLER_START when CH-D under min run time & CH-C only STOP_UNIT_SEQUENCE, got %+v", eval.Actions)
	}
	wantHold := bucketStart.Add(15 * time.Minute)
	if eval.Actions[0].HoldUntil == nil || !eval.Actions[0].HoldUntil.Equal(wantHold) {
		t.Fatalf("holdUntil=%v want %v", eval.Actions[0].HoldUntil, wantHold)
	}
	foundSeqSkip := false
	for _, d := range eval.Diagnostics {
		if d.Code == "DEMAND_STAGE_CAP_STOP_SEQUENCE_SKIPPED" {
			foundSeqSkip = true
		}
	}
	if !foundSeqSkip {
		t.Fatalf("expected STOP_UNIT_SEQUENCE skip diagnostic, got %+v", eval.Diagnostics)
	}

	// Now CH-D is past MinChillerRunDuration -> emits DEMAND_STAGE_CAP with chiller-only STOP and net 60 kW (90 - 30 aux).
	eval2 := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 220), Twin: twin,
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 200, LivePowerKW: 260, SampleCount: 5},
		ZoneTemps:     freshZoneTemps(now, 24.5, 25.0),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 170, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(3.1), RunningSince: demandTimePtr(now.Add(-2 * time.Hour)), LockMode: AssetControlLockUnlocked},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 90, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(4.2), RunningSince: demandTimePtr(now.Add(-2 * time.Hour)), LockMode: AssetControlLockUnlocked},
		},
	})
	if len(eval2.Actions) != 1 || eval2.Actions[0].Kind != DemandActionStageCap || eval2.Actions[0].SuggestedCapability != SuggestedCapabilityStop {
		t.Fatalf("expected DEMAND_STAGE_CAP with STOP, got %+v", eval2.Actions)
	}
	for _, a := range eval2.Actions {
		if a.Kind == DemandActionSetpointTrim {
			t.Fatal("relay site must never receive setpoint trim command")
		}
	}
	assertClose(t, "powerReductionKw", eval2.Actions[0].PowerReductionKW, 60, 0.05)
	assertClose(t, "estimatedPeakReductionKw", eval2.Actions[0].EstimatedPeakReductionKW, 40, 0.05)
	// min(40, 240-220=20) * 40 CNY/kW = 800 CNY
	assertClose(t, "avoidedMonthlyDemandChargeCny", eval2.Actions[0].AvoidedMonthlyDemandChargeCNY, 800, 0.5)

	// Non-REMOTE_AUTO suppresses actions while keeping status.
	manualTwin := makeDemandTwin(SiteControlModeManualOverride, false, true, map[string]commandmodel.Capability{chD: commandmodel.CapabilityStop})
	suppressed := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 220), Twin: manualTwin,
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 200, LivePowerKW: 260, SampleCount: 5},
		ZoneTemps:     freshZoneTemps(now, 24.5),
		Chillers:      []DemandChillerState{{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 170, FeederAuxiliaryPowerKW: 30}, {AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 90, FeederAuxiliaryPowerKW: 30}},
	})
	if suppressed.SuppressedReason != SiteControlModeManualOverride || len(suppressed.Actions) != 0 {
		t.Fatalf("expected suppression in MANUAL_OVERRIDE, got %+v", suppressed)
	}

	// Pre-close single-chiller cap allowed only when zone margin >= 0.8 K.
	mins := 30
	preClose := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 100), Twin: twin,
		ScheduleEval:  &planttwin.ScheduleEvaluation{MinutesUntilClose: &mins},
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 120, LivePowerKW: 130, SampleCount: 5},
		ZoneTemps:     freshZoneTemps(now, 25.0),
		Chillers:      []DemandChillerState{{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 110, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))}},
	})
	if len(preClose.Actions) != 1 || preClose.Actions[0].Kind != DemandActionStageCap {
		t.Fatalf("expected pre-close stage cap with 1.0 K margin, got %+v", preClose)
	}

	// Outside [3.0, 14.5] min no surge extrapolation.
	early := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 100), Twin: twin,
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 2, ElapsedAvgKW: 200, LivePowerKW: 300, SampleCount: 2},
	})
	if early.Status == DemandStatusLiveSurgeImminent || early.ProjectedDemandKW != nil {
		t.Fatalf("early bucket should not extrapolate surge: %+v", early)
	}
}

func TestDemandShavingContinuousTier1AndTier2(t *testing.T) {
	now := time.Date(2026, 10, 29, 6, 5, 0, 0, time.UTC)
	bucketStart := now.Truncate(15 * time.Minute)
	chC := "01a14000-4000-7000-8000-000000000005"
	chD := "01a14000-4000-7000-8000-000000000006"
	twin := makeDemandTwin(SiteControlModeRemoteAuto, true, true, map[string]commandmodel.Capability{
		chC: commandmodel.CapabilityStop, chD: commandmodel.CapabilityStop,
	})
	// Total net chiller power = 200 + 200 = 400 kW -> Tier 1 max (+1.5 K * 3.5%/K) = 21.0 kW.
	// Case 1: required reduction = 10 kW (< 21 kW) -> Tier 1 trim ONLY.
	tier1Only := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 390), Twin: twin,
		CurrentBucket:      &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 380, LivePowerKW: 405, SampleCount: 5},
		ZoneTemps:          freshZoneTemps(now, 24.5),
		CurrentSupplyTempC: demandFloatPtr(7.0), SupplyTempMaxC: demandFloatPtr(10.0),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
		},
	})
	if len(tier1Only.Actions) != 1 || tier1Only.Actions[0].Kind != DemandActionSetpointTrim || !tier1Only.Actions[0].VFDTrimRecommended {
		t.Fatalf("expected Tier 1 trim only with VFD flag, got %+v", tier1Only.Actions)
	}

	// Case 2: required reduction = 60 kW (> 21 kW) -> Tier 1 trim + Tier 2 stage cap!
	tier1And2 := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 360), Twin: twin,
		CurrentBucket:      &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 350, LivePowerKW: 425, SampleCount: 5},
		ZoneTemps:          freshZoneTemps(now, 24.5),
		CurrentSupplyTempC: demandFloatPtr(7.0), SupplyTempMaxC: demandFloatPtr(10.0),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(4.5), RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, MarginalCOP: demandFloatPtr(3.2), RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
		},
	})
	if len(tier1And2.Actions) != 2 || tier1And2.Actions[0].Kind != DemandActionSetpointTrim || tier1And2.Actions[1].Kind != DemandActionStageCap || tier1And2.Actions[1].Tier != 2 || tier1And2.Actions[1].TargetAssetID != chD {
		t.Fatalf("expected Tier 1 + Tier 2 stopping CH-D (lower marginal COP), got %+v", tier1And2.Actions)
	}
}

func TestDemandShavingContinuousFailClosedAndZeroRate(t *testing.T) {
	now := time.Date(2026, 10, 29, 6, 5, 0, 0, time.UTC)
	bucketStart := now.Truncate(15 * time.Minute)
	chC := "01a14000-4000-7000-8000-000000000005"
	chD := "01a14000-4000-7000-8000-000000000006"
	twin := makeDemandTwin(SiteControlModeRemoteAuto, true, true, map[string]commandmodel.Capability{
		chC: commandmodel.CapabilityStop, chD: commandmodel.CapabilityStop,
	})
	missingZone := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 390), Twin: twin,
		CurrentBucket:      &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 380, LivePowerKW: 405, SampleCount: 5},
		CurrentSupplyTempC: demandFloatPtr(7.0), SupplyTempMaxC: demandFloatPtr(10.0),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 230, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
		},
	})
	if len(missingZone.Actions) != 0 {
		t.Fatalf("expected zero actions when ZoneTemps is empty, got %+v", missingZone.Actions)
	}
	foundZoneDiag := false
	for _, d := range missingZone.Diagnostics {
		if d.Code == "ZONE_TEMP_MISSING_OR_STALE" {
			foundZoneDiag = true
		}
	}
	if !foundZoneDiag {
		t.Fatalf("expected ZONE_TEMP_MISSING_OR_STALE diagnostic, got %+v", missingZone.Diagnostics)
	}

	valleyOnly := []tariffmodel.Period{{Code: tariffmodel.PeriodValley, DayType: tariffmodel.DayTypeWeekday, StartMinute: 0, EndMinute: 1440, DemandRatePerKW: 0}}
	zeroRate := EvaluateDemandShaving(DemandShavingInput{
		TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
		Policy: baseDemandPolicy(true, tariffmodel.DemandBillingTouPeriodMaxKW, 200), TariffPeriods: valleyOnly, Twin: twin,
		CurrentBucket: &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 250, LivePowerKW: 300, SampleCount: 5},
		ZoneTemps:     freshZoneTemps(now, 24.5),
		Chillers: []DemandChillerState{
			{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: 150, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: 150, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
		},
	})
	if zeroRate.MarginalDemandRatePerKW != 0 || zeroRate.RequiredReductionKW != 0 || len(zeroRate.Actions) != 0 || zeroRate.Status == DemandStatusLiveSurgeImminent {
		t.Fatalf("zero marginal rate should suppress surge and RequiredReductionKW, got %+v", zeroRate)
	}
	if zeroRate.ProjectedDemandKW == nil {
		t.Fatal("expected projectedDemandKw to remain populated at zero marginal rate")
	}
}

func buildSongyaxuanDemandFrames(t testing.TB) []DemandShavingInput {
	var buckets []PlantBucket
	if tb, ok := t.(*testing.T); ok {
		buckets = readSongyaxuanPlant(tb)
	} else {
		tbT := &testing.T{}
		buckets = readSongyaxuanPlant(tbT)
	}
	chC, chD := "01a14000-4000-7000-8000-000000000005", "01a14000-4000-7000-8000-000000000006"
	twin := makeDemandTwin(SiteControlModeRemoteAuto, false, true, map[string]commandmodel.Capability{
		chC: commandmodel.CapabilityStop, chD: commandmodel.CapabilityStop,
	})
	byTime := map[time.Time]map[string]float64{}
	for _, b := range buckets {
		if b.PowerKW == nil || b.Bucket.Before(time.Date(2026, 10, 22, 0, 0, 0, 0, time.UTC)) {
			continue
		}
		if byTime[b.Bucket] == nil {
			byTime[b.Bucket] = map[string]float64{}
		}
		byTime[b.Bucket][b.DeviceID] = *b.PowerKW
	}
	maxPeak := 0.0
	for _, m := range byTime {
		if s := m[chC] + m[chD]; s > maxPeak {
			maxPeak = s
		}
	}
	pol := baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, maxPeak*0.85)
	frames := make([]DemandShavingInput, 0, 288)
	for ts, m := range byTime {
		pC, pD := m[chC], m[chD]
		if pC <= 5 || pD <= 5 {
			continue
		}
		now := ts.Add(7 * time.Minute)
		frames = append(frames, DemandShavingInput{
			TenantID: testTenant, SiteID: testSite, EvaluatedAt: now, Timezone: "Asia/Shanghai",
			Policy: pol, Twin: twin,
			CurrentBucket: &DemandBucketEvidence{BucketStart: ts, ElapsedMinutes: 7, ElapsedAvgKW: pC + pD, LivePowerKW: pC + pD, SampleCount: 7},
			ZoneTemps:     freshZoneTemps(now, 24.0, 24.4, 24.6),
			Chillers: []DemandChillerState{
				{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, PowerKW: pC, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
				{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, PowerKW: pD, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			},
		})
		if len(frames) == 288 {
			break
		}
	}
	return frames
}

func TestDemandShavingSongyaxuanReplayFeederAuxDeduction(t *testing.T) {
	frames := buildSongyaxuanDemandFrames(t)
	if len(frames) < 200 {
		t.Fatalf("expected >= 200 multi-chiller Songyaxuan frames, got %d", len(frames))
	}
	foundStageCap := false
	for _, f := range frames {
		res := EvaluateDemandShaving(f)
		for _, a := range res.Actions {
			if a.Kind == DemandActionStageCap {
				foundStageCap = true
				var rawPower float64
				for _, ch := range f.Chillers {
					if ch.AssetID == a.TargetAssetID {
						rawPower = ch.PowerKW
					}
				}
				assertClose(t, "feeder aux deducted from "+a.TargetAssetCode, a.PowerReductionKW, rawPower-30, 0.1)
				break
			}
		}
		if foundStageCap {
			break
		}
	}
	if !foundStageCap {
		t.Fatal("expected at least one DEMAND_STAGE_CAP action in Songyaxuan peak replay with 15% lower ceiling")
	}
}

func BenchmarkEvaluateDemandShaving288Frames(b *testing.B) {
	frames := buildSongyaxuanDemandFrames(b)
	if len(frames) == 0 {
		b.Fatal("no frames loaded")
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for j := range frames {
			_ = EvaluateDemandShaving(frames[j])
		}
	}
}

type fakeDemandStore struct {
	oneTenantRecommendations
	saved  map[string]DemandShavingEvaluation
	policy DemandPolicyContext
	twin   *planttwin.SiteTwin
}

func (f *fakeDemandStore) LoadSiteTwin(_ context.Context, scope planttwin.SiteScope, _ time.Time) (planttwin.SiteTwin, error) {
	if f.twin == nil || scope.TenantID != testTenant || scope.SiteID != testSite {
		return planttwin.SiteTwin{}, planttwin.ErrSiteNotFound
	}
	return *f.twin, nil
}

func (f *fakeDemandStore) SaveDemandEvaluation(_ context.Context, eval DemandShavingEvaluation) (DemandShavingEvaluation, error) {
	if f.saved == nil {
		f.saved = map[string]DemandShavingEvaluation{}
	}
	eval.ID = "01990000-8888-7000-8000-000000000001"
	f.saved[eval.TenantID+"|"+eval.SiteID] = eval
	return eval, nil
}
func (f *fakeDemandStore) LatestDemandEvaluation(_ context.Context, tenantID, siteID string) (DemandShavingEvaluation, error) {
	if v, ok := f.saved[tenantID+"|"+siteID]; ok {
		return v, nil
	}
	return DemandShavingEvaluation{}, ErrDemandEvaluationNotFound
}
func (f *fakeDemandStore) LoadDemandPolicyContext(_ context.Context, tenantID, siteID string, _ time.Time) (DemandPolicyContext, error) {
	if tenantID != testTenant || siteID != testSite {
		return DemandPolicyContext{}, ErrDemandEvaluationNotFound
	}
	return f.policy, nil
}

func TestDemandShavingHTTPHandlers(t *testing.T) {
	fixture := newOptimizationFixture(t)
	store := &fakeDemandStore{policy: DemandPolicyContext{Policy: baseDemandPolicy(false, tariffmodel.DemandBillingNone, 0), Timezone: "Asia/Shanghai"}}
	svc, err := NewDefaultService(store, &captureEvaluationSink{}, func() time.Time { return fixture.now })
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewHTTPHandler(svc, &Preparer{}, AuthConfig{GatewayPublicKey: &fixture.signer.PublicKey, GatewaySPIFFE: testGatewaySPIFFE, Now: func() time.Time { return fixture.now }})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler = handler

	getRec := fixture.call(t, http.MethodGet, "/v1/sites/"+testSite+"/optimization/demand-shaving/latest", "", testGatewaySPIFFE, testGatewaySPIFFE, ReadAction, testTenant, testSite)
	if getRec.Code != http.StatusNotFound {
		t.Fatalf("latest before evaluate status=%d body=%s", getRec.Code, getRec.Body.String())
	}

	evalRec := fixture.call(t, http.MethodPost, "/v1/sites/"+testSite+"/optimization/demand-shaving/evaluate", "", testGatewaySPIFFE, testGatewaySPIFFE, WriteAction, testTenant, testSite)
	if evalRec.Code != http.StatusOK {
		t.Fatalf("evaluate status=%d body=%s", evalRec.Code, evalRec.Body.String())
	}
	var got DemandShavingEvaluation
	if err := json.Unmarshal(evalRec.Body.Bytes(), &got); err != nil || got.Status != DemandStatusDisabled || got.ID == "" {
		t.Fatalf("unexpected evaluate body=%s err=%v", evalRec.Body.String(), err)
	}

	getRec2 := fixture.call(t, http.MethodGet, "/v1/sites/"+testSite+"/optimization/demand-shaving/latest", "", testGatewaySPIFFE, testGatewaySPIFFE, ReadAction, testTenant, testSite)
	if getRec2.Code != http.StatusOK {
		t.Fatalf("latest after evaluate status=%d body=%s", getRec2.Code, getRec2.Body.String())
	}

	wrongAction := fixture.call(t, http.MethodPost, "/v1/sites/"+testSite+"/optimization/demand-shaving/evaluate", "", testGatewaySPIFFE, testGatewaySPIFFE, ReadAction, testTenant, testSite)
	if wrongAction.Code != http.StatusForbidden {
		t.Fatalf("evaluate with ReadAction status=%d, want 403", wrongAction.Code)
	}
}

type stubDemandTelemetry struct {
	peakKW     float64
	bucket     *DemandBucketEvidence
	zoneTemps  []DemandZoneTempSample
	zoneFrom   time.Time
	zoneTo     time.Time
	snap       StagingSnapshot
	snapCalled bool
}

func (s *stubDemandTelemetry) ReadMonthMeteredPeakKW(context.Context, string, string, *planttwin.SiteTwin, time.Time, time.Time) (float64, error) {
	return s.peakKW, nil
}
func (s *stubDemandTelemetry) ReadCurrentDemandBucket(context.Context, string, string, *planttwin.SiteTwin, time.Time, time.Time) (*DemandBucketEvidence, error) {
	return s.bucket, nil
}
func (s *stubDemandTelemetry) ReadForecastLoadPoints(context.Context, string, string, string, time.Time, time.Time) ([]DemandForecastPoint, error) {
	return nil, nil
}
func (s *stubDemandTelemetry) ReadLatestZoneTemps(_ context.Context, _, _ string, _ *planttwin.SiteTwin, from, to time.Time) ([]DemandZoneTempSample, error) {
	s.zoneFrom, s.zoneTo = from, to
	return s.zoneTemps, nil
}
func (s *stubDemandTelemetry) ReadStagingSnapshot(context.Context, StagingSnapshotQuery) (StagingSnapshot, error) {
	s.snapCalled = true
	return s.snap, nil
}

func TestServiceEvaluateDemandShavingEndToEnd(t *testing.T) {
	now := time.Date(2026, 10, 29, 6, 5, 0, 0, time.UTC)
	bucketStart := now.Truncate(15 * time.Minute)
	chC := "01a14000-4000-7000-8000-000000000005"
	chD := "01a14000-4000-7000-8000-000000000006"
	chE := "01a14000-4000-7000-8000-000000000007"
	twin := makeDemandTwin(SiteControlModeRemoteAuto, false, true, map[string]commandmodel.Capability{
		chC: commandmodel.CapabilityStopUnitSequence,
		chD: commandmodel.CapabilityStop,
	})
	store := &fakeDemandStore{
		policy: DemandPolicyContext{Policy: baseDemandPolicy(true, tariffmodel.DemandBillingMonthlyMaxKW, 220), Timezone: "Asia/Shanghai"},
		twin:   twin,
	}
	stub := &stubDemandTelemetry{
		peakKW:    210,
		bucket:    &DemandBucketEvidence{BucketStart: bucketStart, ElapsedMinutes: 5, ElapsedAvgKW: 200, LivePowerKW: 260, SampleCount: 5},
		zoneTemps: freshZoneTemps(now, 24.5, 25.0),
		snap: StagingSnapshot{
			SiteControlMode: SiteControlModeRemoteAuto,
			CommandPointIDs: map[string]string{
				chC + "|STOP_UNIT_SEQUENCE": "pt-snap-seq-c",
				chD + "|STOP":               "pt-snap-stop-d",
				chE + "|STOP":               "pt-snap-stop-e",
			},
			Chillers: []ChillerUnitInput{
				{AssetID: chC, AssetCode: "CH-C", RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: now.Add(-time.Minute), Power: &TelemetryValue{Value: 170, Quality: "GOOD", SampledAt: now.Add(-time.Minute)}, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
				{AssetID: chD, AssetCode: "CH-D", RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: now.Add(-time.Minute), Power: &TelemetryValue{Value: 90, Quality: "GOOD", SampledAt: now.Add(-time.Minute)}, FeederAuxiliaryPowerKW: 30, RunningSince: demandTimePtr(now.Add(-2 * time.Hour))},
			},
		},
	}
	svc, err := NewDefaultService(store, &captureEvaluationSink{}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	svc.WithStaging(&StagingEvaluator{Snapshot: stub, TwinLoader: store})

	eval, err := svc.EvaluateDemandShaving(context.Background(), testTenant, testSite)
	if err != nil {
		t.Fatalf("EvaluateDemandShaving error: %v", err)
	}
	if !stub.snapCalled || !stub.zoneFrom.Equal(now.Add(-30*time.Minute)) || !stub.zoneTo.Equal(now) {
		t.Fatalf("unexpected telemetry wiring: snapCalled=%v zoneFrom=%v zoneTo=%v", stub.snapCalled, stub.zoneFrom, stub.zoneTo)
	}
	if eval.Status != DemandStatusLiveSurgeImminent || len(eval.Actions) != 1 {
		t.Fatalf("expected LIVE_SURGE_IMMINENT with 1 action, got %+v", eval)
	}
	act := eval.Actions[0]
	if act.Kind != DemandActionStageCap || act.TargetAssetID != chD || act.SuggestedCapability != SuggestedCapabilityStop || act.SuggestedCommandPointID != "pt-snap-stop-d" {
		t.Fatalf("unexpected stage cap action: %+v", act)
	}
	assertClose(t, "end-to-end powerReductionKw", act.PowerReductionKW, 60, 0.05)
	saved, ok := store.saved[testTenant+"|"+testSite]
	if !ok || saved.ID == "" || len(saved.Actions) != 1 || saved.Actions[0].SuggestedCommandPointID != "pt-snap-stop-d" {
		t.Fatalf("persisted evaluation mismatch: ok=%v saved=%+v", ok, saved)
	}

	// Snapshot MANUAL_OVERRIDE must suppress actions even when twin reports REMOTE_AUTO.
	stub.snap.SiteControlMode = SiteControlModeManualOverride
	suppressed, err := svc.EvaluateDemandShaving(context.Background(), testTenant, testSite)
	if err != nil {
		t.Fatalf("suppressed EvaluateDemandShaving error: %v", err)
	}
	if suppressed.SuppressedReason != SiteControlModeManualOverride || len(suppressed.Actions) != 0 {
		t.Fatalf("expected snapshot MANUAL_OVERRIDE suppression, got %+v", suppressed)
	}

	// Direct guard checks on ClickHouseInputReader without needing a live server.
	var nilReader ClickHouseInputReader
	monthStart := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	if peak, err := nilReader.ReadMonthMeteredPeakKW(context.Background(), testTenant, testSite, twin, monthStart, monthStart.Add(10*time.Minute)); err != nil || peak != 0 {
		t.Fatalf("unfinished first bucket should return 0,nil without querying; got peak=%v err=%v", peak, err)
	}
	if _, err := nilReader.ReadForecastLoadPoints(context.Background(), testTenant, testSite, "not-a-uuid", now, now.Add(time.Hour)); err == nil {
		t.Fatal("expected invalid forecastJobID to be rejected before querying ClickHouse")
	}
	if temps, err := nilReader.ReadLatestZoneTemps(context.Background(), testTenant, testSite, nil, now.Add(-30*time.Minute), now); err != nil || temps != nil {
		t.Fatalf("nil twin should return nil,nil; got %+v err=%v", temps, err)
	}
	noZoneTwin := makeDemandTwin(SiteControlModeRemoteAuto, false, false, map[string]commandmodel.Capability{chD: commandmodel.CapabilityStop})
	if temps, err := nilReader.ReadLatestZoneTemps(context.Background(), testTenant, testSite, noZoneTwin, now.Add(-30*time.Minute), now); err != nil || temps != nil {
		t.Fatalf("twin without RoleZoneTemp should return nil,nil; got %+v err=%v", temps, err)
	}
}
