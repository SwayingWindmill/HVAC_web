package fdd

import (
	"fmt"
	"math"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

const (
	meterMismatchOwnCorrMax      = 0.25
	meterMismatchPeerCorrMin     = 0.75
	meterMismatchMinPowerFrac    = 0.08
	meterMismatchMaxPowerMult    = 2.5
	meterMismatchFallbackMinKW   = 1.0
	meterMismatchOwnFallbackKW   = 0.5
	supplyReturnStartupSkipMin   = 10
	supplyReturnMinValidMinutes  = 15
	supplyReturnThresholdK       = 0.5
	supplyReturnMinReversedShare = 0.60
)

type meterAssetCandidate struct {
	unit     planttwin.PlantUnit
	runPB    planttwin.PointBinding
	hasRun   bool
	runMask  []int8
	powerPB  planttwin.PointBinding
	hasPower bool
	power    *denseSeries
	ratedKW  float64
	auxKW    float64
	hasTrans bool
	onCount  int
	offCount int
}

func checkMeterSlaveMismatch(twin planttwin.SiteTwin, idx sampleIndex) CommissioningCheckResult {
	res := CommissioningCheckResult{
		Code:     CommissioningCheckMeterSlaveMismatch,
		Title:    "电表与机组接线核对",
		Findings: []CommissioningFinding{},
	}
	units := twin.UnitsByType(planttwin.AssetTypeChiller, planttwin.AssetTypeChilledWaterPump, planttwin.AssetTypeCoolingWaterPump)
	candidates := make([]meterAssetCandidate, 0, len(units))
	anyTransitions := false
	for _, u := range units {
		cand := meterAssetCandidate{unit: u, ratedKW: derefFloat(u.RatedPowerKW), auxKW: math.Max(0, u.FeederAuxiliaryPowerKW)}
		if runPB, ok := twin.ResolveAssetPoint(u.AssetID, planttwin.RoleRunState); ok {
			cand.runPB, cand.hasRun = runPB, true
			if ds := idx.get(runPB.DeviceID, runPB.PointCode); ds != nil && ds.run != nil {
				cand.runMask = ds.run
				prev := int8(-1)
				for _, v := range ds.run {
					switch v {
					case 1:
						cand.onCount++
					case 0:
						cand.offCount++
					}
					if prev != -1 && v != -1 && v != prev {
						cand.hasTrans, anyTransitions = true, true
					}
					if v != -1 {
						prev = v
					}
				}
			}
		}
		if pwrPB, ok := twin.ResolveAssetPoint(u.AssetID, planttwin.RoleActivePower); ok {
			cand.powerPB, cand.hasPower = pwrPB, true
			cand.power = idx.get(pwrPB.DeviceID, pwrPB.PointCode)
		}
		candidates = append(candidates, cand)
	}
	res.CheckedCount = len(candidates)
	if len(candidates) < 2 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "参与核对的冷机或水泵不足两台，跳过电表接线交叉核对。"
		return res
	}
	activeMasks := 0
	for i := range candidates {
		if candidates[i].onCount > 0 && candidates[i].offCount > 0 {
			activeMasks++
		}
	}
	if !anyTransitions && activeMasks == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "近 24 小时设备启停状态无变化，暂无法交叉核对电表与机组对应关系。"
		return res
	}

	reportedPairs := make(map[string]bool)
	for i := range candidates {
		ci := candidates[i]
		if !ci.hasRun || ci.runMask == nil || (!ci.hasTrans && (ci.onCount == 0 || ci.offCount == 0)) {
			continue
		}
		if !ci.hasPower || ci.power == nil {
			continue
		}
		ciScale := powerScaleToKW(firstNonEmpty(ci.power.unit, ci.powerPB.Unit))
		ownCorr, ownNet, _ := correlateRunPower(ci.runMask, ci.power, ci.auxKW, ciScale)
		ownWeak := (ci.ratedKW > 0 && ownNet < meterMismatchMinPowerFrac*ci.ratedKW) ||
			(ci.ratedKW <= 0 && ownNet < meterMismatchOwnFallbackKW) ||
			ownCorr < meterMismatchOwnCorrMax
		if !ownWeak {
			continue
		}
		bestIdx, bestCorr, bestNet := -1, -1.0, 0.0
		for j := range candidates {
			if j == i || !candidates[j].hasPower || candidates[j].power == nil {
				continue
			}
			cj := candidates[j]
			if strings.EqualFold(ci.powerPB.DeviceID, cj.powerPB.DeviceID) && ci.powerPB.PointCode == cj.powerPB.PointCode {
				continue
			}
			cjScale := powerScaleToKW(firstNonEmpty(cj.power.unit, cj.powerPB.Unit))
			if cj.hasRun && cj.runMask != nil && cj.onCount > 0 && cj.offCount > 0 {
				if runCorr, runOverlap := correlateRunMasks(ci.runMask, cj.runMask); runOverlap >= 4 && runCorr >= meterMismatchPeerCorrMin {
					continue
				}
				if cjOwnCorr, _, cjOwnOverlap := correlateRunPower(cj.runMask, cj.power, cj.auxKW, cjScale); cjOwnOverlap >= 4 && cjOwnCorr >= meterMismatchPeerCorrMin {
					continue
				}
			}
			corr, netKW, overlap := correlateRunPower(ci.runMask, cj.power, cj.auxKW, cjScale)
			if overlap < 4 || corr < meterMismatchPeerCorrMin {
				continue
			}
			minAmp := meterMismatchFallbackMinKW
			if ci.ratedKW > 0 {
				minAmp = meterMismatchMinPowerFrac * ci.ratedKW
			}
			if netKW < minAmp {
				continue
			}
			maxRatedKW := math.Max(ci.ratedKW, cj.ratedKW)
			if maxRatedKW > 0 && netKW > meterMismatchMaxPowerMult*maxRatedKW {
				continue
			}
			if corr > bestCorr {
				bestIdx, bestCorr, bestNet = j, corr, netKW
			}
		}
		if bestIdx < 0 {
			continue
		}
		cj := candidates[bestIdx]
		pairKey := canonicalPairKey(ci.unit.AssetID, cj.unit.AssetID)
		if reportedPairs[pairKey] {
			continue
		}
		reportedPairs[pairKey] = true
		nameI, nameJ := unitDisplayName(ci.unit), unitDisplayName(cj.unit)
		locI := formatBindingLocation(ci.powerPB, parsePointMeta(ci.powerPB.SourceMetadata))
		locJ := formatBindingLocation(cj.powerPB, parsePointMeta(cj.powerPB.SourceMetadata))
		rVal, netVal := roundTo(bestCorr, 2), roundTo(bestNet, 1)
		res.Findings = append(res.Findings, CommissioningFinding{
			Code: string(CommissioningCheckMeterSlaveMismatch), Severity: CommissioningStatusFail,
			SubjectLabel: nameI, PeerLabel: nameJ, LocationHint: locI + " ↔ " + locJ,
			Message:         fmt.Sprintf("%s启停时自身电表功率几乎无联动（相关系数 %.2f），反而与%s绑定的电表高度同步（相关系数 %.2f，净功率变化 %.1f kW），疑似两块电表接线或从站地址填反。", nameI, ownCorr, nameJ, rVal, netVal),
			Action:          fmt.Sprintf("请到配电柜核对「%s」与「%s」两块电表的表号、RS485 从站地址或电流互感器接线，确认与后台绑定的点位一一对应。", locI, locJ),
			EvidenceSummary: fmt.Sprintf("自身相关性 %.2f · 对侧相关性 %.2f · 净功率变化 %.1f kW", ownCorr, rVal, netVal),
			MeasuredValue:   &netVal, PeerCorrelation: &rVal, Unit: "kW",
			PointCodes: compactStrings(ci.powerPB.PointCode, cj.powerPB.PointCode),
		})
	}
	if len(res.Findings) > 0 {
		res.Status = CommissioningStatusFail
		res.Summary = fmt.Sprintf("发现 %d 组电表与机组对应关系疑似接反，请现场核对。", len(res.Findings))
		return res
	}
	res.Status = CommissioningStatusPass
	res.Summary = fmt.Sprintf("已交叉核对 %d 台设备的启停与电表功率，未发现接线错配。", res.CheckedCount)
	return res
}

func correlateRunMasks(a, b []int8) (corr float64, overlap int) {
	n := min(len(a), len(b))
	var sumX, sumY float64
	for i := 0; i < n; i++ {
		if (a[i] != 0 && a[i] != 1) || (b[i] != 0 && b[i] != 1) {
			continue
		}
		sumX, sumY, overlap = sumX+float64(a[i]), sumY+float64(b[i]), overlap+1
	}
	if overlap < 2 {
		return 0, overlap
	}
	mx, my := sumX/float64(overlap), sumY/float64(overlap)
	var num, dx2, dy2 float64
	for i := 0; i < n; i++ {
		if (a[i] != 0 && a[i] != 1) || (b[i] != 0 && b[i] != 1) {
			continue
		}
		dx, dy := float64(a[i])-mx, float64(b[i])-my
		num, dx2, dy2 = num+dx*dy, dx2+dx*dx, dy2+dy*dy
	}
	denom := math.Sqrt(dx2 * dy2)
	if denom == 0 || !finite(denom) {
		return 0, overlap
	}
	return num / denom, overlap
}

func correlateRunPower(run []int8, pwr *denseSeries, auxKW, pScale float64) (corr, netKW float64, overlap int) {
	if pwr == nil || len(run) == 0 {
		return 0, 0, 0
	}
	var sumX, sumY, onSum, offSum float64
	var onN, offN int
	n := min(len(run), len(pwr.vals))
	for i := 0; i < n; i++ {
		r, p := run[i], pwr.vals[i]*pScale
		if (r != 0 && r != 1) || math.IsNaN(p) {
			continue
		}
		sumX, sumY, overlap = sumX+float64(r), sumY+p, overlap+1
		if r == 1 {
			onSum, onN = onSum+p, onN+1
		} else {
			offSum, offN = offSum+p, offN+1
		}
	}
	if onN > 0 && offN > 0 {
		netKW = (onSum / float64(onN)) - (offSum / float64(offN))
	} else if onN > 0 {
		netKW = (onSum / float64(onN)) - auxKW
	}
	if overlap < 2 || onN == 0 || offN == 0 {
		return 0, netKW, overlap
	}
	mx, my := sumX/float64(overlap), sumY/float64(overlap)
	var num, dx2, dy2 float64
	for i := 0; i < n; i++ {
		r, p := run[i], pwr.vals[i]*pScale
		if (r != 0 && r != 1) || math.IsNaN(p) {
			continue
		}
		dx, dy := float64(r)-mx, p-my
		num, dx2, dy2 = num+dx*dy, dx2+dx*dx, dy2+dy*dy
	}
	denom := math.Sqrt(dx2 * dy2)
	if denom == 0 || !finite(denom) {
		return 0, netKW, overlap
	}
	return num / denom, netKW, overlap
}

type tempPairCheck struct {
	label      string
	first      planttwin.PointBinding
	second     planttwin.PointBinding
	firstLabel string
	secLabel   string
	activeMask []bool
}

func checkSupplyReturnReversed(twin planttwin.SiteTwin, idx sampleIndex) CommissioningCheckResult {
	res := CommissioningCheckResult{
		Code:     CommissioningCheckSupplyReturnReversed,
		Title:    "供回水温度探头核对",
		Findings: []CommissioningFinding{},
	}
	chillers := twin.UnitsByType(planttwin.AssetTypeChiller)
	anyActive := make([]bool, idx.minutes)
	perChiller := make(map[string][]bool, len(chillers))
	for _, ch := range chillers {
		mask := chillerSteadyRunningMask(twin, idx, ch)
		perChiller[strings.ToLower(ch.AssetID)] = mask
		for m, on := range mask {
			if on {
				anyActive[m] = true
			}
		}
	}
	var pairs []tempPairCheck
	if sup, ok1 := firstRolePoint(twin.PointsByRole(planttwin.RoleSupplyWaterTemp)); ok1 {
		if ret, ok2 := firstRolePoint(twin.PointsByRole(planttwin.RoleReturnWaterTemp)); ok2 {
			pairs = append(pairs, tempPairCheck{
				label: "冷冻水总管", first: sup, second: ret,
				firstLabel: "总供水", secLabel: "总回水", activeMask: anyActive,
			})
		}
	}
	for _, ch := range chillers {
		mask, name := perChiller[strings.ToLower(ch.AssetID)], unitDisplayName(ch)
		if lwt, ok1 := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleCHWLeavingTemp); ok1 {
			if ewt, ok2 := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleCHWEnteringTemp); ok2 {
				pairs = append(pairs, tempPairCheck{
					label: name + " 蒸发器", first: lwt, second: ewt,
					firstLabel: "冷冻出水", secLabel: "冷冻回水", activeMask: mask,
				})
			}
		}
		if cwe, ok1 := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleCWEnteringTemp); ok1 {
			if cwl, ok2 := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleCWLeavingTemp); ok2 {
				pairs = append(pairs, tempPairCheck{
					label: name + " 冷却水", first: cwe, second: cwl,
					firstLabel: "冷却进水", secLabel: "冷却出水", activeMask: mask,
				})
			}
		}
	}
	if len(pairs) == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "当前站点未配置成对的供回水或进出水温度测点。"
		return res
	}
	res.CheckedCount = len(pairs)
	evaluated := 0
	for _, pair := range pairs {
		s1, s2 := idx.get(pair.first.DeviceID, pair.first.PointCode), idx.get(pair.second.DeviceID, pair.second.PointCode)
		if s1 == nil || s2 == nil {
			continue
		}
		valid, reversed, sumDiff := 0, 0, 0.0
		for m := 0; m < idx.minutes; m++ {
			if !pair.activeMask[m] || math.IsNaN(s1.vals[m]) || math.IsNaN(s2.vals[m]) {
				continue
			}
			diff := s1.vals[m] - s2.vals[m]
			valid, sumDiff = valid+1, sumDiff+diff
			if diff > supplyReturnThresholdK {
				reversed++
			}
		}
		if valid < supplyReturnMinValidMinutes {
			continue
		}
		evaluated++
		share := float64(reversed) / float64(valid)
		if share >= supplyReturnMinReversedShare {
			meanDiff := roundTo(sumDiff/float64(valid), 2)
			loc1 := formatBindingLocation(pair.first, parsePointMeta(pair.first.SourceMetadata))
			loc2 := formatBindingLocation(pair.second, parsePointMeta(pair.second.SourceMetadata))
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: string(CommissioningCheckSupplyReturnReversed), Severity: CommissioningStatusFail,
				SubjectLabel: pair.label, LocationHint: loc1 + " ↔ " + loc2,
				Message:         fmt.Sprintf("%s稳态运行时「%s」持续高于「%s」（平均倒挂 %.2f K，占比 %.0f%%），疑似温度探头安装位置或通道对调。", pair.label, pair.firstLabel, pair.secLabel, meanDiff, share*100),
				Action:          fmt.Sprintf("请现场核对「%s」与「%s」两支温度探头的管路套管位置和采集通道编号，确认后修正映射。", loc1, loc2),
				EvidenceSummary: fmt.Sprintf("有效 %d 分钟 · 平均倒挂 %.2f K · 异常占比 %.0f%%", valid, meanDiff, share*100),
				MeasuredValue:   &meanDiff, Unit: "K", PointCodes: compactStrings(pair.first.PointCode, pair.second.PointCode),
			})
		}
	}
	if evaluated == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "冷机稳态运行时间不足 15 分钟，暂无法判定温度探头是否接反。"
		return res
	}
	if len(res.Findings) > 0 {
		res.Status = CommissioningStatusFail
		res.Summary = fmt.Sprintf("发现 %d 组温度探头疑似供回水接反，请现场核对。", len(res.Findings))
		return res
	}
	res.Status = CommissioningStatusPass
	res.Summary = fmt.Sprintf("已核对 %d 组供回水/进出水温度探头，温差方向均符合运行物理规律。", evaluated)
	return res
}

func chillerSteadyRunningMask(twin planttwin.SiteTwin, idx sampleIndex, ch planttwin.PlantUnit) []bool {
	mask, raw, hasData := make([]bool, idx.minutes), make([]bool, idx.minutes), false
	if runPB, ok := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleRunState); ok {
		if ds := idx.get(runPB.DeviceID, runPB.PointCode); ds != nil && ds.run != nil {
			hasData = true
			for m, v := range ds.run {
				raw[m] = v == 1
			}
		}
	}
	if !hasData {
		if pwrPB, ok := twin.ResolveAssetPoint(ch.AssetID, planttwin.RoleActivePower); ok {
			if ds := idx.get(pwrPB.DeviceID, pwrPB.PointCode); ds != nil {
				threshold := 5.0
				if rated := derefFloat(ch.RatedPowerKW); rated > 0 {
					threshold = math.Max(0, ch.FeederAuxiliaryPowerKW) + 0.1*rated
				}
				pScale := powerScaleToKW(firstNonEmpty(ds.unit, pwrPB.Unit))
				for m, v := range ds.vals {
					raw[m] = !math.IsNaN(v) && v*pScale > threshold
				}
			}
		}
	}
	skipUntil := -1
	for m := 0; m < idx.minutes; m++ {
		if raw[m] && m > 0 && !raw[m-1] {
			skipUntil = m + supplyReturnStartupSkipMin
		}
		if raw[m] && m >= skipUntil {
			mask[m] = true
		}
	}
	return mask
}
