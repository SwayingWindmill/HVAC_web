package optimization

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/nameplate"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

const (
	coastMinWindowMinutes         = 10
	coastDefaultMaxWindowMinutes  = 35
	coastMinConfiguredMaxMinutes  = 15
	coastMaxConfiguredMaxMinutes  = 60
	coastSingleChillerMaxMinutes  = 25
	coastDefaultZoneTempMaxC      = 26.0
	coastZoneTempSafetyMarginC    = 0.3
	coastSoleChillerDriftCPerMin  = 0.04
	coastMultiChillerDriftCPerMin = 0.025
	coastSlopeWindow              = 30 * time.Minute
	coastSlopeMinSpanMinutes      = 5.0
)

type coastCandidate struct {
	unit           ChillerUnitInput
	rawPowerKW     float64
	netPowerKW     float64
	powerBasis     string
	metered        bool
	fit            *ChillerFit
	ratedCapKW     float64
	supplyC        *float64
	condenserC     *float64
	marginalCOP    float64
	hasMarginalCOP bool
}

func coastDiag(assetID, assetCode, status, reason, detail string) *StagingDiagnostic {
	return &StagingDiagnostic{Scope: RecommendationKindPreCloseCoastStop, AssetID: assetID, AssetCode: assetCode, Status: status, Reason: reason, Detail: detail}
}

func scheduleFromSnapshot(snapshot StagingSnapshot) *planttwin.OperatingSchedule {
	if snapshot.OperatingSchedule != nil {
		return snapshot.OperatingSchedule
	}
	if snapshot.Twin != nil {
		return &snapshot.Twin.Schedule
	}
	return nil
}

func effectiveCoastWindowMinutes(sched *planttwin.OperatingSchedule) int {
	if sched != nil && sched.CoastDownLagMinutes >= coastMinConfiguredMaxMinutes {
		return min(coastMaxConfiguredMaxMinutes, max(coastMinConfiguredMaxMinutes, sched.CoastDownLagMinutes))
	}
	return coastDefaultMaxWindowMinutes
}

func hasRunningCHWP(auxiliaries []AuxiliaryUnitInput, at time.Time, policy StagingPolicy) bool {
	for _, aux := range auxiliaries {
		if assetType, ok := normalizeAuxiliaryAssetType(aux.AssetType); ok && assetType == AssetTypeCHWP {
			if running, _ := resolveAuxiliaryRunning(aux, at, policy); running {
				return true
			}
		}
	}
	return false
}

func zoneProbeKey(sample TelemetryValue) string {
	dev := strings.ToLower(strings.TrimSpace(sample.DeviceID))
	src := strings.ToLower(strings.TrimSpace(sample.SourceKey))
	pt := strings.ToLower(strings.TrimSpace(sample.PointKey))
	if dev == "" && src == "" && pt == "" {
		return ""
	}
	return dev + "\x00" + src + "\x00" + pt
}

func collectFreshGoodZoneTemps(samples []TelemetryValue, at time.Time, maxAge time.Duration) ([]float64, bool) {
	type chosen struct {
		value     float64
		sampledAt time.Time
	}
	byProbe := make(map[string]chosen, len(samples))
	values := make([]float64, 0, len(samples))
	sawStale := false
	for _, sample := range samples {
		ok, reason := isFreshGoodObservation(sample.Quality, sample.SampledAt, at, maxAge)
		if !ok {
			sawStale = sawStale || reason == "STALE"
			continue
		}
		if !finite(sample.Value) {
			continue
		}
		key := zoneProbeKey(sample)
		if key == "" {
			values = append(values, sample.Value)
			continue
		}
		sampled := sample.SampledAt.UTC()
		prev, exists := byProbe[key]
		if !exists || sampled.After(prev.sampledAt) || (sampled.Equal(prev.sampledAt) && sample.Value > prev.value) {
			byProbe[key] = chosen{value: sample.Value, sampledAt: sampled}
		}
	}
	for _, item := range byProbe {
		values = append(values, item.value)
	}
	sort.Float64s(values)
	return values, sawStale
}

func representativeZoneTempC(sortedValues []float64) float64 {
	n := len(sortedValues)
	if n == 0 {
		return 0
	}
	if n <= 4 {
		return sortedValues[n-1]
	}
	pos := 0.8 * float64(n-1)
	lo, hi := int(math.Floor(pos)), int(math.Ceil(pos))
	if lo == hi {
		return sortedValues[lo]
	}
	return sortedValues[lo] + (pos-float64(lo))*(sortedValues[hi]-sortedValues[lo])
}

func trailingZoneWarmupRateCPerMin(history []TelemetryValue, at time.Time, maxAge time.Duration) float64 {
	if len(history) == 0 {
		return 0
	}
	atUTC := at.UTC()
	windowStart, earliestKeep, freshEnd := atUTC.Add(-coastSlopeWindow), atUTC.Add(-coastSlopeWindow-maxAge), atUTC.Add(-maxAge)
	byProbe := map[string][]TelemetryValue{}
	for _, s := range history {
		if !strings.EqualFold(strings.TrimSpace(s.Quality), "GOOD") || !finite(s.Value) || s.SampledAt.IsZero() {
			continue
		}
		sampled := s.SampledAt.UTC()
		if sampled.After(atUTC) || sampled.Before(earliestKeep) {
			continue
		}
		s.SampledAt = sampled
		key := zoneProbeKey(s)
		byProbe[key] = append(byProbe[key], s)
	}
	maxSlope := 0.0
	for _, probe := range byProbe {
		sort.SliceStable(probe, func(i, j int) bool { return probe[i].SampledAt.Before(probe[j].SampledAt) })
		end := probe[len(probe)-1]
		if end.SampledAt.Before(freshEnd) {
			continue
		}
		anchorIdx := -1
		for i, s := range probe {
			if !s.SampledAt.After(windowStart) {
				anchorIdx = i
			}
		}
		if anchorIdx < 0 {
			for i, s := range probe {
				if !s.SampledAt.Before(windowStart) {
					anchorIdx = i
					break
				}
			}
		}
		if anchorIdx < 0 {
			continue
		}
		anchor := probe[anchorIdx]
		dtMin := end.SampledAt.Sub(anchor.SampledAt).Minutes()
		if dtMin >= coastSlopeMinSpanMinutes {
			if slope := (end.Value - anchor.Value) / dtMin; finite(slope) && slope > maxSlope {
				maxSlope = slope
			}
		}
	}
	return maxSlope
}

func resolveCoastCandidatePower(unit ChillerUnitInput, at time.Time, policy StagingPolicy) (float64, float64, string, bool) {
	if unit.Power != nil {
		if ok, _ := isFreshGoodObservation(unit.Power.Quality, unit.Power.SampledAt, at, policy.MaxTelemetryAge); ok && finite(unit.Power.Value) && unit.Power.Value > 0 {
			raw, aux := unit.Power.Value, math.Max(0, unit.FeederAuxiliaryPowerKW)
			basis := "METER"
			if aux > 0 {
				basis = "NET_METER_MINUS_FEEDER_AUX"
			}
			return raw, math.Max(0, raw-aux), basis, true
		}
	}
	if unit.RatedPowerKW > 0 && finite(unit.RatedPowerKW) {
		return unit.RatedPowerKW, unit.RatedPowerKW, "NAMEPLATE", false
	}
	return 0, 0, "UNMETERED", false
}

func populateCoastMarginalCOP(candidates []coastCandidate, totalCapKW float64, plantLoad *TelemetryValue, at time.Time, maxAge time.Duration) {
	if plantLoad == nil || totalCapKW <= 0 {
		return
	}
	if ok, _ := isFreshGoodObservation(plantLoad.Quality, plantLoad.SampledAt, at, maxAge); !ok || !finite(plantLoad.Value) || plantLoad.Value <= 0 {
		return
	}
	for i := range candidates {
		c := &candidates[i]
		if c.fit == nil || c.fit.Status != ChillerFitted || c.ratedCapKW <= 0 || c.supplyC == nil {
			continue
		}
		_, hasCond := c.fit.Coefficients["condenserReturnTempC"]
		if (c.fit.withCondenser || hasCond) && c.condenserC == nil {
			continue
		}
		refKW := fitCapacityReferenceKW(c.unit, *c.fit)
		if refKW <= 0 {
			continue
		}
		loadRatio := (plantLoad.Value * (c.ratedCapKW / totalCapKW)) / refKW
		if cop, ok := c.fit.safePredictCOP(loadRatio, *c.supplyC, c.condenserC); ok && cop > 0.5 && nameplate.COPPlausible(cop, *c.supplyC, c.condenserC) {
			c.marginalCOP, c.hasMarginalCOP = cop, true
		}
	}
}

func betterCoastCandidate(a, b coastCandidate) bool {
	if a.hasMarginalCOP != b.hasMarginalCOP {
		return a.hasMarginalCOP
	}
	if a.hasMarginalCOP {
		if copA, copB := round(a.marginalCOP, 6), round(b.marginalCOP, 6); copA != copB {
			return copA < copB
		}
	}
	if netA, netB := round(a.netPowerKW, 6), round(b.netPowerKW, 6); netA != netB {
		return netA > netB
	}
	if a.unit.AssetCode != b.unit.AssetCode {
		return a.unit.AssetCode < b.unit.AssetCode
	}
	return a.unit.AssetID < b.unit.AssetID
}

func collectRunningCoastCandidates(snapshot StagingSnapshot, at time.Time, policy StagingPolicy) ([]coastCandidate, float64, bool, float64, *StagingDiagnostic) {
	fits := indexChillerFits(snapshot.ChillerFits)
	running := make([]coastCandidate, 0, len(snapshot.Chillers))
	totalPowerKW, allMetered, totalCapKW := 0.0, true, 0.0
	for _, unit := range snapshot.Chillers {
		state, reason := resolveChillerRunState(unit, at, policy)
		switch state {
		case RunStateStarting:
			return nil, 0, false, 0, coastDiag(unit.AssetID, unit.AssetCode, "SUPPRESSED", "PLANT_CHILLER_STARTING", fmt.Sprintf("冷机 %s 处于开机过渡中（STARTING），暂不生成收市余冷停机建议。", unitDisplayName(unit)))
		case RunStateUnknown:
			return nil, 0, false, 0, coastDiag(unit.AssetID, unit.AssetCode, "SUPPRESSED", reason, fmt.Sprintf("冷机 %s 运行状态不可信（%s），无法确认收市余冷停机条件。", unitDisplayName(unit), reason))
		case RunStateRunning:
			rawKW, netKW, basis, metered := resolveCoastCandidatePower(unit, at, policy)
			if metered {
				totalPowerKW += rawKW
			} else {
				allMetered = false
			}
			fit := matchChillerFit(unit, fits)
			ratedCap := effectiveChillerCapacityKW(unit, fit)
			totalCapKW += ratedCap
			running = append(running, coastCandidate{
				unit: unit, rawPowerKW: rawKW, netPowerKW: netKW, powerBasis: basis, metered: metered,
				fit: fit, ratedCapKW: ratedCap,
				supplyC:    resolveFreshTemp(unit.ChwLeavingC, snapshot.HeaderSupplyC, at, policy.MaxTelemetryAge),
				condenserC: resolveFreshTemp(unit.CwLeavingC, nil, at, policy.MaxTelemetryAge),
			})
		}
	}
	return running, totalPowerKW, allMetered, totalCapKW, nil
}

func selectCoastCandidate(snapshot StagingSnapshot, running []coastCandidate, at time.Time, policy StagingPolicy) (*coastCandidate, *StagingDiagnostic) {
	var best *coastCandidate
	rejReason, rejDetail, rejID, rejCode := "NO_CANDIDATE_ELIGIBLE", "没有满足锁定与最小运行时长要求的冷机可供收市余冷停机。", "", ""
	for i := range running {
		cand := running[i]
		if lock, locked := lookupAssetControlLock(snapshot.AssetControlLocks, cand.unit.AssetID, cand.unit.AssetCode); locked {
			rejReason, rejID, rejCode = "ASSET_CONTROL_LOCKED", cand.unit.AssetID, cand.unit.AssetCode
			rejDetail = fmt.Sprintf("冷机 %s 已被单机锁定（%s）%s，不作为收市余冷停机对象。", unitDisplayName(cand.unit), lock.LockMode, lockReasonSuffix(lock.Reason))
			continue
		}
		if !chillerMeetsMinRunDuration(cand.unit, at, policy) {
			rejReason, rejID, rejCode = "CHILLER_MIN_RUN_TIME_NOT_MET", cand.unit.AssetID, cand.unit.AssetCode
			rejDetail = fmt.Sprintf("冷机 %s 连续运行时间尚未满足 %.0f 分钟最小运行时长要求。", unitDisplayName(cand.unit), policy.MinChillerRunDuration.Minutes())
			continue
		}
		if cand.netPowerKW < policy.MinimumPowerSavingKW {
			rejReason, rejID, rejCode = "SAVING_BELOW_THRESHOLD", cand.unit.AssetID, cand.unit.AssetCode
			rejDetail = fmt.Sprintf("冷机 %s 扣除合并馈线辅机后净可省电功率 %.2f kW，低于 %.1f kW 门槛。", unitDisplayName(cand.unit), cand.netPowerKW, policy.MinimumPowerSavingKW)
			continue
		}
		if best == nil || betterCoastCandidate(cand, *best) {
			copied := cand
			best = &copied
		}
	}
	if best == nil {
		return nil, coastDiag(rejID, rejCode, "SUPPRESSED", rejReason, rejDetail)
	}
	return best, nil
}

func evaluatePreCloseCoastStop(
	snapshot StagingSnapshot,
	policy StagingPolicy,
	schedEval planttwin.ScheduleEvaluation,
	sched *planttwin.OperatingSchedule,
	stageDownEmitted bool,
) (*StagingRecommendationDraft, *StagingDiagnostic) {
	if schedEval.OperatingState != planttwin.OperatingStateScheduledOpen || schedEval.MinutesUntilClose == nil {
		return nil, coastDiag("", "", "NO_OP", "NOT_SCHEDULED_OPEN", "当前未处于常规供冷运行区间，不评估收市余冷提前停机。")
	}
	minsUntilClose := *schedEval.MinutesUntilClose
	maxCoast := effectiveCoastWindowMinutes(sched)
	if minsUntilClose < coastMinWindowMinutes || minsUntilClose > maxCoast {
		return nil, coastDiag("", "", "NO_OP", "OUTSIDE_COAST_WINDOW", fmt.Sprintf("距离打烊剩余 %d 分钟，未处于 %d–%d 分钟收市余冷滑行窗口内。", minsUntilClose, coastMinWindowMinutes, maxCoast))
	}
	if strings.ToUpper(strings.TrimSpace(snapshot.SiteControlMode)) != SiteControlModeRemoteAuto {
		detail, active := siteControlExitDetail(snapshot)
		if !active {
			detail = "站点未处于远程自动控制（REMOTE_AUTO）模式，暂停生成收市余冷停机建议。"
		} else {
			detail = fmt.Sprintf("%s，暂停生成收市余冷停机建议。", detail)
		}
		return nil, coastDiag("", "", "SUPPRESSED", "SITE_CONTROL_EXIT_ACTIVE", detail)
	}
	if stageDownEmitted {
		return nil, coastDiag("", "", "NO_OP", "STAGE_DOWN_ALREADY_EMITTED", "本轮评估已给出冷机减台停机建议，不重复生成收市余冷停机建议。")
	}

	at := snapshot.EvaluatedAt.UTC()
	running, totalPowerKW, allMetered, totalCapKW, stateDiag := collectRunningCoastCandidates(snapshot, at, policy)
	if stateDiag != nil {
		return nil, stateDiag
	}
	if len(running) == 0 {
		return nil, coastDiag("", "", "NO_OP", "ZERO_CHILLERS_RUNNING", "当前没有正在运行的冷机，无需收市余冷停机。")
	}
	if len(running) == 1 && minsUntilClose > coastSingleChillerMaxMinutes {
		return nil, coastDiag(running[0].unit.AssetID, running[0].unit.AssetCode, "NO_OP", "SINGLE_CHILLER_COAST_TOO_EARLY", fmt.Sprintf("仅 1 台冷机运行且距离打烊仍有 %d 分钟（大于 %d 分钟），暂缓最后一台冷机余冷停机。", minsUntilClose, coastSingleChillerMaxMinutes))
	}
	if !hasRunningCHWP(snapshot.Auxiliaries, at, policy) {
		return nil, coastDiag("", "", "SUPPRESSED", "NO_RUNNING_CHWP", "未检测到运行中的冷冻水泵，无法利用冷冻水管网蓄冷循环滑行，暂停收市余冷停机建议。")
	}

	freshZones, sawStale := collectFreshGoodZoneTemps(snapshot.ZoneTemperatures, at, policy.MaxTelemetryAge)
	if len(freshZones) == 0 {
		if sawStale {
			return nil, coastDiag("", "", "SUPPRESSED", "ZONE_TEMP_STALE", "室内温度无线探头读数已过期，按安全原则不生成收市余冷停机建议。")
		}
		return nil, coastDiag("", "", "SUPPRESSED", "ZONE_TEMP_MISSING", "缺少新鲜有效的室内温度读数，按安全原则不生成收市余冷停机建议。")
	}

	zoneMaxC := coastDefaultZoneTempMaxC
	if snapshot.ZoneTempMaxC > 0 && finite(snapshot.ZoneTempMaxC) {
		zoneMaxC = snapshot.ZoneTempMaxC
	}
	currentZoneC := representativeZoneTempC(freshZones)
	driftFloor := coastMultiChillerDriftCPerMin
	if len(running) == 1 {
		driftFloor = coastSoleChillerDriftCPerMin
	}
	effectiveRate := trailingZoneWarmupRateCPerMin(snapshot.ZoneTempHistory, at, policy.MaxTelemetryAge) + driftFloor
	projectedCloseC := currentZoneC + effectiveRate*float64(minsUntilClose)
	allowedCloseC := zoneMaxC - coastZoneTempSafetyMarginC
	if projectedCloseC > allowedCloseC+1e-9 {
		return nil, coastDiag("", "", "SUPPRESSED", "ZONE_TEMP_COAST_MARGIN_INSUFFICIENT", fmt.Sprintf("当前代表室内温度 %.2f ℃，按 %.3f ℃/分钟温升推算打烊前将达 %.2f ℃，超出安全上限 %.2f ℃，暂不提前停机。", currentZoneC, effectiveRate, projectedCloseC, allowedCloseC))
	}

	if len(running) >= 2 {
		populateCoastMarginalCOP(running, totalCapKW, snapshot.PlantCoolingLoad, at, policy.MaxTelemetryAge)
	}
	best, selDiag := selectCoastCandidate(snapshot, running, at, policy)
	if selDiag != nil {
		return nil, selDiag
	}

	target := best.unit
	targetID := target.AssetID
	if targetID == "" {
		targetID = target.AssetCode
	}
	rawShiftHours := float64(minsUntilClose) / 60.0
	shiftHours, savingKW, shiftKWh := round(rawShiftHours, 4), round(best.netPowerKW, 2), round(best.netPowerKW*rawShiftHours, 2)
	projCloseRounded, zoneMaxRounded := round(projectedCloseC, 2), round(zoneMaxC, 2)
	suggestedCap := SuggestedCapabilityStop
	suggestedPointID := lookupCommandPointID(snapshot.CommandPointIDs, targetID, target.AssetCode, SuggestedCapabilityStop)
	if suggestedPointID == "" {
		if seqPointID := lookupCommandPointID(snapshot.CommandPointIDs, targetID, target.AssetCode, SuggestedCapabilityStopUnitSequence); seqPointID != "" {
			return nil, coastDiag(targetID, target.AssetCode, "SUPPRESSED", "CHILLER_ONLY_STOP_UNAVAILABLE", fmt.Sprintf("冷机 %s 仅登记了顺序停机指令（%s），停机后会连带关闭配套辅机与冷冻水泵，无法保持余冷循环，暂停收市余冷停机建议。", unitDisplayName(target), SuggestedCapabilityStopUnitSequence))
		}
	}
	returnNote := ""
	if snapshot.HeaderReturnC != nil {
		if ok, _ := isFreshGoodObservation(snapshot.HeaderReturnC.Quality, snapshot.HeaderReturnC.SampledAt, at, policy.MaxTelemetryAge); ok && finite(snapshot.HeaderReturnC.Value) {
			returnNote = fmt.Sprintf("，冷冻水总回水温度 %.1f ℃", snapshot.HeaderReturnC.Value)
		}
	}
	pumpNote := ""
	if len(running) == 1 {
		pumpNote = "；停机后须保持冷冻水泵继续循环至打烊，利用管网与建筑蓄冷平滑降温"
	}
	rationale := fmt.Sprintf("距离计划打烊剩余 %d 分钟，当前代表室内温度 %.1f ℃%s，预计打烊前室内温度约 %.1f ℃（安全上限 %.1f ℃）。建议人工确认提前停运 %s（扣除合并馈线辅机后净省 %.1f kW，滑行窗口内约省 %.1f kWh）%s。", minsUntilClose, currentZoneC, returnNote, projCloseRounded, allowedCloseC, unitDisplayName(target), savingKW, shiftKWh, pumpNote)
	preconditions := []string{
		fmt.Sprintf("人工确认模式（%s）：必须经值班主管复核确认后方可下发 %s 停机指令。", ConfirmationModeManual, suggestedCap),
		fmt.Sprintf("确认室内温度（当前 %.1f ℃）及预计打烊温度 %.1f ℃ 仍满足 %.1f ℃ 舒适上限（保留 0.3 ℃ 安全余量）。", currentZoneC, projCloseRounded, zoneMaxRounded),
	}
	if len(running) == 1 {
		preconditions = append(preconditions, "本次将停运最后一台运行冷机：必须保持冷冻水泵继续循环至打烊，利用冷冻水蓄冷缓冲末端负荷。")
	} else {
		preconditions = append(preconditions, fmt.Sprintf("保留其余 %d 台运行冷机与冷冻水泵维持供冷循环至打烊。", len(running)-1))
	}
	draft := StagingRecommendationDraft{
		ID:   deterministicV7(snapshot.SiteID+":"+RecommendationKindPreCloseCoastStop, targetID, at),
		Kind: RecommendationKindPreCloseCoastStop, ConfirmationMode: ConfirmationModeManual,
		RequiresSupervisorReview: true, RequiresTOTP: false,
		SuggestedCapability: suggestedCap, SuggestedCommandPointID: suggestedPointID,
		TargetAssetID: targetID, TargetAssetCode: target.AssetCode, TargetAssetName: target.AssetName, TargetAssetType: AssetTypeChiller,
		PredictedPowerSavingKW: savingKW, EstimatedHourlySavingKWh: savingKW, EstimatedShiftSavingKWh: shiftKWh, ShiftHours: shiftHours,
		PowerSavingBasis: best.powerBasis, CoastMinutes: &minsUntilClose, ProjectedCloseZoneTempC: &projCloseRounded, ZoneTempMaxC: &zoneMaxRounded,
		Rationale: rationale, Preconditions: preconditions,
	}
	if allMetered && totalPowerKW > 0 {
		curPower, projPower := round(totalPowerKW, 2), round(math.Max(0, totalPowerKW-best.netPowerKW), 2)
		draft.CurrentTotalPowerKW, draft.ProjectedTotalPowerKW = &curPower, &projPower
	}
	return &draft, coastDiag(targetID, target.AssetCode, "RECOMMENDED", "PRE_CLOSE_COAST_STOP_ELIGIBLE", rationale)
}
