package optimization

import (
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

func baseCoastSnapshot(at time.Time, sched *planttwin.OperatingSchedule) StagingSnapshot {
	fresh := at.Add(-2 * time.Minute)
	runSince := at.Add(-2 * time.Hour)
	return StagingSnapshot{
		TenantID:          testPlantTenantID,
		SiteID:            testPlantSiteID,
		EvaluatedAt:       at,
		SiteControlMode:   SiteControlModeRemoteAuto,
		OperatingSchedule: sched,
		PlantCoolingLoad:  &TelemetryValue{Value: 520, Quality: "GOOD", SampledAt: fresh},
		HeaderSupplyC:     &TelemetryValue{Value: 7.2, Quality: "GOOD", SampledAt: fresh},
		HeaderReturnC:     &TelemetryValue{Value: 10.6, Quality: "GOOD", SampledAt: fresh},
		ZoneTemperatures: []TelemetryValue{
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.2, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", PointKey: "banquet_room_temperature", Value: 23.6, Quality: "GOOD", SampledAt: fresh},
		},
		ZoneTempHistory: []TelemetryValue{
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.0, Quality: "GOOD", SampledAt: at.Add(-30 * time.Minute)},
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.2, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", PointKey: "banquet_room_temperature", Value: 23.3, Quality: "GOOD", SampledAt: at.Add(-30 * time.Minute)},
			{DeviceID: "room", PointKey: "banquet_room_temperature", Value: 23.6, Quality: "GOOD", SampledAt: fresh},
		},
		CommandPointIDs: map[string]string{
			canonicalCommandPointKey("chiller-a", SuggestedCapabilityStop):             "pt-chiller-a-stop",
			canonicalCommandPointKey("chiller-b", SuggestedCapabilityStop):             "pt-chiller-b-stop",
			canonicalCommandPointKey("chiller-c", SuggestedCapabilityStop):             "pt-chiller-c-stop",
		},
		Chillers: []ChillerUnitInput{
			{
				AssetID: "asset-chiller-a", AssetCode: "chiller-a", AssetName: "A 机组",
				RatedCapacityKW: 572, RatedPowerKW: 127.5,
				RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh, RunningSince: &runSince,
				Power:       &TelemetryValue{Value: 64, Quality: "GOOD", SampledAt: fresh},
				ChwLeavingC: &TelemetryValue{Value: 7.2, Quality: "GOOD", SampledAt: fresh},
				CwLeavingC:  &TelemetryValue{Value: 31.5, Quality: "GOOD", SampledAt: fresh},
			},
			{
				AssetID: "asset-chiller-b", AssetCode: "chiller-b", AssetName: "B 机组",
				RatedCapacityKW: 572, RatedPowerKW: 127.5,
				RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh, RunningSince: &runSince,
				Power:       &TelemetryValue{Value: 82, Quality: "GOOD", SampledAt: fresh},
				ChwLeavingC: &TelemetryValue{Value: 7.0, Quality: "GOOD", SampledAt: fresh},
				CwLeavingC:  &TelemetryValue{Value: 32.0, Quality: "GOOD", SampledAt: fresh},
			},
		},
		Auxiliaries: []AuxiliaryUnitInput{
			{
				AssetID: "asset-chwp-1", AssetCode: "chwp-1", AssetName: "1 号冷冻泵",
				AssetType: AssetTypeCHWP, RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh,
				ServesChillerIDs: []string{"asset-chiller-a", "asset-chiller-b"},
			},
		},
	}
}

func songyaxuanCloseSchedule(closeHour, closeMin, coastLagMin int) *planttwin.OperatingSchedule {
	slots := make([]planttwin.ScheduleSlot, 0, 7)
	for dow := 1; dow <= 7; dow++ {
		slots = append(slots, planttwin.ScheduleSlot{
			DayOfWeek:   dow,
			StartMinute: 10 * 60,
			EndMinute:   closeHour*60 + closeMin,
		})
	}
	return &planttwin.OperatingSchedule{
		Timezone:            "Asia/Shanghai",
		CoastDownLagMinutes: coastLagMin,
		Slots:               slots,
	}
}

func TestPreCloseCoastStopReplaysSongyaxuanEvening(t *testing.T) {
	buckets := readSongyaxuanPlant(t)
	// 2026-10-29T12:15:00Z is 20:15 Asia/Shanghai; Songyaxuan shut down at 20:45 (12:45Z).
	at := time.Date(2026, 10, 29, 12, 15, 0, 0, time.UTC)
	from := at.AddDate(0, 0, -13)
	fit := FitPlant(buckets, from, at)

	byDev := map[string]PlantBucket{}
	for _, b := range buckets {
		if b.Bucket.Equal(at) {
			byDev[b.DeviceID] = b
		}
	}
	loadKW := 0.0
	if b, ok := byDev["01a14000-4000-7000-8000-000000000009"]; ok && b.CoolingKW != nil {
		loadKW = *b.CoolingKW
	}
	bBucket := byDev["01a14000-4000-7000-8000-000000000005"]
	aBucket := byDev["01a14000-4000-7000-8000-000000000006"]
	if loadKW <= 0 || bBucket.PowerKW == nil || aBucket.PowerKW == nil {
		t.Fatalf("missing Songyaxuan evening bucket at %s: load=%v B=%+v A=%+v", at, loadKW, bBucket, aBucket)
	}

	fresh := at.Add(-2 * time.Minute)
	runSince := at.Add(-3 * time.Hour)
	snap := StagingSnapshot{
		TenantID:          testPlantTenantID,
		SiteID:            testPlantSiteID,
		EvaluatedAt:       at,
		SiteControlMode:   SiteControlModeRemoteAuto,
		OperatingSchedule: songyaxuanCloseSchedule(20, 45, 0),
		PlantCoolingLoad:  &TelemetryValue{Value: loadKW, Quality: "GOOD", SampledAt: fresh},
		HeaderSupplyC:     &TelemetryValue{Value: derefFloat(aBucket.ChwLeavingC), Quality: "GOOD", SampledAt: fresh},
		HeaderReturnC:     &TelemetryValue{Value: derefFloat(aBucket.ChwEnteringC), Quality: "GOOD", SampledAt: fresh},
		ZoneTemperatures: []TelemetryValue{
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.4, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", PointKey: "banquet_room_temperature", Value: 23.8, Quality: "GOOD", SampledAt: fresh},
		},
		ZoneTempHistory: []TelemetryValue{
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.2, Quality: "GOOD", SampledAt: at.Add(-30 * time.Minute)},
			{DeviceID: "room", PointKey: "room_temperature", Value: 23.4, Quality: "GOOD", SampledAt: fresh},
		},
		ChillerFits: fit.Chillers,
		Chillers: []ChillerUnitInput{
			{
				AssetID: "01a14000-3000-7000-8000-000000000001", AssetCode: "chiller-a", AssetName: "A 机组",
				MeterDeviceID: "01a14000-4000-7000-8000-000000000006", RatedCapacityKW: 572, RatedPowerKW: 127.5,
				RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh, RunningSince: &runSince,
				Power:       &TelemetryValue{Value: *aBucket.PowerKW, Quality: "GOOD", SampledAt: fresh},
				ChwLeavingC: ptrTelemetry(aBucket.ChwLeavingC, fresh),
				CwLeavingC:  ptrTelemetry(aBucket.CwLeavingC, fresh),
			},
			{
				AssetID: "01a14000-3000-7000-8000-000000000002", AssetCode: "chiller-b", AssetName: "B 机组",
				MeterDeviceID: "01a14000-4000-7000-8000-000000000005", RatedCapacityKW: 572, RatedPowerKW: 127.5,
				RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh, RunningSince: &runSince,
				Power:       &TelemetryValue{Value: *bBucket.PowerKW, Quality: "GOOD", SampledAt: fresh},
				ChwLeavingC: ptrTelemetry(bBucket.ChwLeavingC, fresh),
				CwLeavingC:  ptrTelemetry(bBucket.CwLeavingC, fresh),
			},
		},
		Auxiliaries: []AuxiliaryUnitInput{
			{
				AssetID: "chwp-1", AssetCode: "chwp-1", AssetType: AssetTypeCHWP,
				RunState: RunStateRunning, RunStateQuality: "GOOD", RunStateAt: fresh,
				ServesChillerIDs: []string{"01a14000-3000-7000-8000-000000000001", "01a14000-3000-7000-8000-000000000002"},
			},
		},
	}

	eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
	if err != nil {
		t.Fatalf("EvaluateStaging error: %v", err)
	}
	var coast *StagingRecommendationDraft
	for i := range eval.Recommendations {
		if eval.Recommendations[i].Kind == RecommendationKindChillerStageDown {
			t.Fatalf("unexpected CHILLER_STAGE_DOWN on full-load 519.9 kW evening frame: %+v", eval.Recommendations[i])
		}
		if eval.Recommendations[i].Kind == RecommendationKindPreCloseCoastStop {
			coast = &eval.Recommendations[i]
		}
	}
	if coast == nil {
		t.Fatalf("expected PRE_CLOSE_COAST_STOP recommendation, diagnostics=%+v", eval.Diagnostics)
	}
	if coast.CoastMinutes == nil || *coast.CoastMinutes != 30 {
		t.Fatalf("CoastMinutes = %v, want 30", coast.CoastMinutes)
	}
	if math.Abs(coast.ShiftHours-0.5) > 1e-4 {
		t.Fatalf("ShiftHours = %v, want 0.5", coast.ShiftHours)
	}
	if coast.ProjectedCloseZoneTempC == nil || *coast.ProjectedCloseZoneTempC > 25.7 {
		t.Fatalf("ProjectedCloseZoneTempC = %v, want <= 25.7", coast.ProjectedCloseZoneTempC)
	}
	wantShiftKWh := round(coast.PredictedPowerSavingKW*0.5, 2)
	if math.Abs(coast.EstimatedShiftSavingKWh-wantShiftKWh) > 0.05 {
		t.Fatalf("EstimatedShiftSavingKWh = %v, want ~%v", coast.EstimatedShiftSavingKWh, wantShiftKWh)
	}
}

func ptrTelemetry(val *float64, at time.Time) *TelemetryValue {
	if val == nil {
		return nil
	}
	return &TelemetryValue{Value: *val, Quality: "GOOD", SampledAt: at}
}

func TestPreCloseCoastStopEdgeCases(t *testing.T) {
	at := shanghaiTime(2026, 11, 19, 20, 40)
	sched := songyaxuanCloseSchedule(21, 0, 0)

	t.Run("room near 26C blocked", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.ZoneTemperatures = []TelemetryValue{{DeviceID: "room", PointKey: "room_temperature", Value: 25.4, Quality: "GOOD", SampledAt: at.Add(-time.Minute)}}
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		if findRec(eval.Recommendations, RecommendationKindPreCloseCoastStop) != nil {
			t.Fatalf("expected warm zone to block coast stop")
		}
		if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "SUPPRESSED", "ZONE_TEMP_COAST_MARGIN_INSUFFICIENT") {
			t.Fatalf("diagnostics = %+v", eval.Diagnostics)
		}
	})

	t.Run("stale wireless probe blocked", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.ZoneTemperatures = []TelemetryValue{{DeviceID: "room", PointKey: "room_temperature", Value: 23.0, Quality: "GOOD", SampledAt: at.Add(-20 * time.Minute)}}
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "SUPPRESSED", "ZONE_TEMP_STALE") {
			t.Fatalf("diagnostics = %+v", eval.Diagnostics)
		}
	})

	t.Run("no running CHWP blocked", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.Auxiliaries[0].RunState = RunStateStopped
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "SUPPRESSED", "NO_RUNNING_CHWP") {
			t.Fatalf("diagnostics = %+v", eval.Diagnostics)
		}
	})

	t.Run("non-REMOTE_AUTO mode emits SUPPRESSED", func(t *testing.T) {
		for _, mode := range []string{"", SiteControlModeManualOverride} {
			snap := baseCoastSnapshot(at, sched)
			snap.SiteControlMode = mode
			eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
			if err != nil {
				t.Fatal(err)
			}
			if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "SUPPRESSED", "SITE_CONTROL_EXIT_ACTIVE") {
				t.Fatalf("mode=%q diagnostics = %+v", mode, eval.Diagnostics)
			}
		}
	})

	t.Run("locked chiller skipped and feeder aux deducted", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.AssetControlLocks = map[string]AssetControlLockInfo{"asset-chiller-b": {LockMode: "MANUAL_LOCK", Reason: "值班保留"}}
		snap.Chillers[0].FeederAuxiliaryPowerKW = 30
		snap.Chillers[0].Power.Value = 80
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		rec := findRec(eval.Recommendations, RecommendationKindPreCloseCoastStop)
		if rec == nil || rec.TargetAssetCode != "chiller-a" {
			t.Fatalf("rec = %+v, diags = %+v", rec, eval.Diagnostics)
		}
		if rec.PredictedPowerSavingKW != 50 || rec.PowerSavingBasis != "NET_METER_MINUS_FEEDER_AUX" {
			t.Fatalf("expected 50 kW net saving after 30 kW feeder aux deduction, got %+v", rec)
		}
	})

	t.Run("single chiller <=25m allowed with pump note vs >25m skipped", func(t *testing.T) {
		snapOK := baseCoastSnapshot(shanghaiTime(2026, 11, 19, 20, 35), sched)
		snapOK.Chillers = snapOK.Chillers[:1]
		evalOK, err := EvaluateStaging(snapOK, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		rec := findRec(evalOK.Recommendations, RecommendationKindPreCloseCoastStop)
		if rec == nil || *rec.CoastMinutes != 25 {
			t.Fatalf("expected sole chiller coast stop at 25m, rec=%+v diags=%+v", rec, evalOK.Diagnostics)
		}
		if len(rec.Preconditions) < 3 || rec.PredictedPowerSavingKW != 64 {
			t.Fatalf("unexpected sole chiller draft: %+v", rec)
		}

		snapEarly := baseCoastSnapshot(shanghaiTime(2026, 11, 19, 20, 30), sched)
		snapEarly.Chillers = snapEarly.Chillers[:1]
		evalEarly, err := EvaluateStaging(snapEarly, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		if !hasDiagnostic(evalEarly.Diagnostics, RecommendationKindPreCloseCoastStop, "NO_OP", "SINGLE_CHILLER_COAST_TOO_EARLY") {
			t.Fatalf("diagnostics = %+v", evalEarly.Diagnostics)
		}
	})

	t.Run("CHILLER_STAGE_DOWN emitted skips duplicate coast stop", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.PlantCoolingLoad.Value = 300
		snap.ChillerFits = []ChillerFit{
			fittedChillerForTest("asset-chiller-a", 572, 4.0),
			fittedChillerForTest("asset-chiller-b", 572, 4.0),
		}
		snap.Chillers[0].Power.Value = 80
		snap.Chillers[1].Power.Value = 80
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		if findRec(eval.Recommendations, RecommendationKindChillerStageDown) == nil {
			t.Fatalf("expected stage down precondition, diags=%+v", eval.Diagnostics)
		}
		if findRec(eval.Recommendations, RecommendationKindPreCloseCoastStop) != nil {
			t.Fatalf("should skip duplicate coast stop when stage down already emitted")
		}
		if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "NO_OP", "STAGE_DOWN_ALREADY_EMITTED") {
			t.Fatalf("diagnostics = %+v", eval.Diagnostics)
		}
	})

	t.Run("P80 used for >4 probes and coast lag clamped to [15,60]", func(t *testing.T) {
		got := representativeZoneTempC([]float64{21, 22, 23, 24, 29})
		if math.Abs(got-25.0) > 1e-6 {
			t.Fatalf("P80([21,22,23,24,29]) = %v, want 25.0", got)
		}
		if representativeZoneTempC([]float64{21, 22, 23, 25}) != 25 {
			t.Fatalf("<=4 probes should return max")
		}
		if effectiveCoastWindowMinutes(&planttwin.OperatingSchedule{CoastDownLagMinutes: 10}) != 35 {
			t.Fatalf("lag < 15 should fall back to default 35")
		}
		if effectiveCoastWindowMinutes(&planttwin.OperatingSchedule{CoastDownLagMinutes: 90}) != 60 {
			t.Fatalf("lag > 60 should clamp to 60")
		}
	})

	t.Run("chiller-only STOP preferred over STOP_UNIT_SEQUENCE", func(t *testing.T) {
		snap := baseCoastSnapshot(at, sched)
		snap.CommandPointIDs = map[string]string{
			canonicalCommandPointKey("chiller-a", SuggestedCapabilityStopUnitSequence): "pt-chiller-a-stop-seq",
			canonicalCommandPointKey("chiller-a", SuggestedCapabilityStop):             "pt-chiller-a-stop",
			canonicalCommandPointKey("chiller-b", SuggestedCapabilityStopUnitSequence): "pt-chiller-b-stop-seq",
			canonicalCommandPointKey("chiller-b", SuggestedCapabilityStop):             "pt-chiller-b-stop",
		}
		eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
		if err != nil {
			t.Fatal(err)
		}
		rec := findRec(eval.Recommendations, RecommendationKindPreCloseCoastStop)
		if rec == nil || rec.SuggestedCapability != SuggestedCapabilityStop || rec.SuggestedCommandPointID != "pt-chiller-b-stop" {
			t.Fatalf("expected chiller-only STOP, rec=%+v diags=%+v", rec, eval.Diagnostics)
		}
	})

	t.Run("STOP_UNIT_SEQUENCE only suppresses sole and multi chiller coast stop", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			sole bool
		}{
			{name: "sole running chiller", sole: true},
			{name: "multi running chillers", sole: false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				snap := baseCoastSnapshot(at, sched)
				if tc.sole {
					snap.Chillers = snap.Chillers[:1]
				}
				snap.CommandPointIDs = map[string]string{
					canonicalCommandPointKey("chiller-a", SuggestedCapabilityStopUnitSequence): "pt-chiller-a-stop-seq",
					canonicalCommandPointKey("chiller-b", SuggestedCapabilityStopUnitSequence): "pt-chiller-b-stop-seq",
				}
				eval, err := EvaluateStaging(snap, DefaultStagingPolicy())
				if err != nil {
					t.Fatal(err)
				}
				if findRec(eval.Recommendations, RecommendationKindPreCloseCoastStop) != nil {
					t.Fatalf("expected coast stop suppressed when only STOP_UNIT_SEQUENCE is registered")
				}
				if !hasDiagnostic(eval.Diagnostics, RecommendationKindPreCloseCoastStop, "SUPPRESSED", "CHILLER_ONLY_STOP_UNAVAILABLE") {
					t.Fatalf("diagnostics = %+v", eval.Diagnostics)
				}
			})
		}
	})

	t.Run("duplicate zone probes deduplicated before representative temperature", func(t *testing.T) {
		fresh := at.Add(-time.Minute)
		older := at.Add(-5 * time.Minute)
		samples := []TelemetryValue{
			{DeviceID: " Room ", SourceKey: "SRC-1", PointKey: "room_temperature", Value: 24.1, Quality: "GOOD", SampledAt: older},
			{DeviceID: "room", SourceKey: "src-1", PointKey: "ROOM_TEMPERATURE", Value: 22.0, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", SourceKey: "src-2", PointKey: "room_temperature", Value: 22.5, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", SourceKey: "src-3", PointKey: "room_temperature", Value: 23.0, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", SourceKey: "src-4", PointKey: "room_temperature", Value: 23.5, Quality: "GOOD", SampledAt: fresh},
			{DeviceID: "room", SourceKey: "src-5", PointKey: "room_temperature", Value: 29.0, Quality: "GOOD", SampledAt: fresh},
		}
		got, sawStale := collectFreshGoodZoneTemps(samples, at, DefaultMaxTelemetryAge)
		if sawStale || len(got) != 5 || got[0] != 22.0 {
			t.Fatalf("got=%v sawStale=%v, want 5 unique probes starting at 22.0", got, sawStale)
		}
		if math.Abs(representativeZoneTempC(got)-24.6) > 1e-6 {
			t.Fatalf("P80 = %v, want 24.6", representativeZoneTempC(got))
		}
	})

	t.Run("betterCoastCandidate is transitive across mixed marginal COP availability", func(t *testing.T) {
		a := coastCandidate{unit: ChillerUnitInput{AssetCode: "a", AssetID: "1"}, hasMarginalCOP: true, marginalCOP: 5.0, netPowerKW: 70}
		b := coastCandidate{unit: ChillerUnitInput{AssetCode: "b", AssetID: "2"}, hasMarginalCOP: false, netPowerKW: 60}
		c := coastCandidate{unit: ChillerUnitInput{AssetCode: "c", AssetID: "3"}, hasMarginalCOP: true, marginalCOP: 3.0, netPowerKW: 50}
		all := []coastCandidate{a, b, c}
		for i := range all {
			for j := range all {
				if i == j && betterCoastCandidate(all[i], all[j]) {
					t.Fatalf("not irreflexive for %d", i)
				}
				if betterCoastCandidate(all[i], all[j]) && betterCoastCandidate(all[j], all[i]) {
					t.Fatalf("not asymmetric for %d, %d", i, j)
				}
				for k := range all {
					if betterCoastCandidate(all[i], all[j]) && betterCoastCandidate(all[j], all[k]) && !betterCoastCandidate(all[i], all[k]) {
						t.Fatalf("not transitive for %d -> %d -> %d", i, j, k)
					}
				}
			}
		}
		if !betterCoastCandidate(c, a) || !betterCoastCandidate(a, b) || !betterCoastCandidate(c, b) {
			t.Fatalf("expected order c > a > b")
		}
	})
}

func TestBuildStagingSnapshotPopulatesZoneAndReturnRoles(t *testing.T) {
	at := time.Date(2026, 11, 19, 12, 30, 0, 0, time.UTC)
	twin := planttwin.SiteTwin{
		Scope: planttwin.SiteScope{TenantID: testPlantTenantID, SiteID: testPlantSiteID}, Timezone: "Asia/Shanghai",
		PointBindings: []planttwin.PointBinding{
			{PointID: "p-ret", DeviceID: "d-btu", PointCode: "return_water_temperature", WireSourceKey: "return_water_temperature", PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeSite, SemanticRole: planttwin.RoleReturnWaterTemp},
			{PointID: "p-z1", DeviceID: "d-room", PointCode: "room_temperature", WireSourceKey: "room_temperature", PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeSpace, SemanticRole: planttwin.RoleZoneTemp},
			{PointID: "p-z1-alias", DeviceID: "d-room", PointCode: "room_temperature", WireSourceKey: "room_temperature", PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeSpace, SemanticRole: planttwin.RoleZoneTemp},
		},
	}
	ret, zNow, zPrev := 10.8, 23.6, 23.2
	latest := []stagingTelemetryRow{
		{DeviceID: "d-btu", TelemetryKey: "return_water_temperature", ValueNumber: &ret, Quality: "GOOD", SampledAt: at.Add(-time.Minute)},
		{DeviceID: "d-room", TelemetryKey: "room_temperature", ValueNumber: &zNow, Quality: "GOOD", SampledAt: at.Add(-time.Minute)},
	}
	history := []stagingTelemetryRow{
		{DeviceID: "d-room", TelemetryKey: "room_temperature", ValueNumber: &zPrev, Quality: "GOOD", SampledAt: at.Add(-30 * time.Minute)},
		{DeviceID: "d-room", TelemetryKey: "room_temperature", ValueNumber: &zNow, Quality: "GOOD", SampledAt: at.Add(-time.Minute)},
	}
	snap := buildStagingSnapshotFromObservations(testPlantTenantID, testPlantSiteID, at, &twin, nil, latest, history)
	if snap.HeaderReturnC == nil || snap.HeaderReturnC.Value != 10.8 {
		t.Fatalf("HeaderReturnC = %+v", snap.HeaderReturnC)
	}
	if len(snap.ZoneTemperatures) != 1 || snap.ZoneTemperatures[0].Value != 23.6 || len(snap.ZoneTempHistory) != 2 {
		t.Fatalf("zone temps=%+v hist=%+v", snap.ZoneTemperatures, snap.ZoneTempHistory)
	}
}

func findRec(recs []StagingRecommendationDraft, kind string) *StagingRecommendationDraft {
	for i := range recs {
		if recs[i].Kind == kind {
			return &recs[i]
		}
	}
	return nil
}

func fittedChillerForTest(deviceID string, capKW, cop float64) ChillerFit {
	return ChillerFit{
		DeviceID:          deviceID,
		Status:            ChillerFitted,
		CapacityReference: &CapacityReference{KW: capKW},
		Coefficients: map[string]float64{
			"intercept":               cop,
			"loadRatio":               0,
			"loadRatioSquared":        0,
			"chilledWaterSupplyTempC": 0,
		},
	}
}

func BenchmarkPreCloseCoastStop288Frames(b *testing.B) {
	dayStart := shanghaiTime(2026, 11, 19, 0, 0)
	sched := songyaxuanCloseSchedule(21, 0, 35)
	frames := make([]StagingSnapshot, 288)
	for i := range frames {
		at := dayStart.Add(time.Duration(i*5) * time.Minute)
		frames[i] = baseCoastSnapshot(at, sched)
	}
	policy := DefaultStagingPolicy()
	b.ResetTimer()
	for n := 0; n < b.N; n++ {
		for i := range frames {
			if _, err := EvaluateStaging(frames[i], policy); err != nil {
				b.Fatal(fmt.Sprintf("frame %d: %v", i, err))
			}
		}
	}
	perFrame := b.Elapsed() / time.Duration(max(1, b.N)*len(frames))
	if perFrame >= 2*time.Millisecond {
		b.Fatalf("per-frame latency %v exceeded 2ms limit", perFrame)
	}
}
