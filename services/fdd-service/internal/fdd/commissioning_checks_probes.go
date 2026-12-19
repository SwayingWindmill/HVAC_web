package fdd

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

const (
	energyMinIntegralKWh        = 10.0
	energyFrozenDeltaKWh        = 0.01
	energyMinRatio              = 0.2
	energyMaxRatio              = 5.0
	energyMaxPowerGapMinutes    = 15
	wirelessMinDropoutThreshold = 2 * time.Hour
	wirelessSentinelLowC        = -39.5
	wirelessSentinelHighC       = 84.5
	wirelessFlatlineMinSamples  = 30
	wirelessLowBatteryPct       = 20.0
)

func checkEnergyCounterStuck(twin planttwin.SiteTwin, idx sampleIndex) CommissioningCheckResult {
	res := CommissioningCheckResult{
		Code:     CommissioningCheckEnergyCounterStuck,
		Title:    "电表累计电量与功率积分核对",
		Findings: []CommissioningFinding{},
	}
	powerByDev := make(map[string]planttwin.PointBinding)
	counterByDev := make(map[string]planttwin.PointBinding)
	for _, pb := range twin.PointBindings {
		devKey := strings.ToLower(pb.DeviceID)
		if pb.SemanticRole == planttwin.RoleActivePower {
			if _, exists := powerByDev[devKey]; !exists {
				powerByDev[devKey] = pb
			}
		}
		if isElectricEnergyCounter(pb) {
			if _, exists := counterByDev[devKey]; !exists {
				counterByDev[devKey] = pb
			}
		}
	}
	devs := make([]string, 0, len(powerByDev))
	for devKey := range powerByDev {
		if _, ok := counterByDev[devKey]; ok {
			devs = append(devs, devKey)
		}
	}
	sort.Strings(devs)
	if len(devs) == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "当前站点暂无同时绑定有功功率与累计电量的电表。"
		return res
	}
	res.CheckedCount = len(devs)
	evaluated := 0
	for _, devKey := range devs {
		pPB, cPB := powerByDev[devKey], counterByDev[devKey]
		pDS, cDS := idx.get(pPB.DeviceID, pPB.PointCode), idx.get(cPB.DeviceID, cPB.PointCode)
		if pDS == nil || cDS == nil {
			continue
		}
		firstC, lastC := -1, -1
		for m, v := range cDS.vals {
			if !math.IsNaN(v) {
				if firstC < 0 {
					firstC = m
				}
				lastC = m
			}
		}
		if firstC < 0 || lastC <= firstC {
			continue
		}
		deltaE := (cDS.vals[lastC] - cDS.vals[firstC]) * energyScaleToKWh(firstNonEmpty(cDS.unit, cPB.Unit))
		integralKWh := integrateTrapezoidKWh(pDS.vals, firstC, lastC, powerScaleToKW(firstNonEmpty(pDS.unit, pPB.Unit)))
		if integralKWh < energyMinIntegralKWh {
			continue
		}
		evaluated++
		loc := formatBindingLocation(cPB, parsePointMeta(cPB.SourceMetadata))
		devLabel := deviceDisplayName(twin, cPB.DeviceID, cPB.DeviceCode)
		switch {
		case deltaE >= 0 && deltaE <= energyFrozenDeltaKWh:
			val := roundTo(deltaE, 3)
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "COUNTER_FROZEN", Severity: CommissioningStatusFail, SubjectLabel: devLabel, LocationHint: loc,
				Message:         fmt.Sprintf("电表「%s」累计电量在 %.1f kWh 用电期间几乎不动（增量 %.3f kWh），疑似电度寄存器地址配错或表计冻结。", devLabel, integralKWh, val),
				Action:          fmt.Sprintf("请检查「%s」的累计电量寄存器地址与数据类型配置，并与表头液晶屏读数比对。", loc),
				EvidenceSummary: fmt.Sprintf("功率积分 %.1f kWh · 电量增量 %.3f kWh", integralKWh, val),
				MeasuredValue:   &val, Unit: "kWh", PointCodes: compactStrings(cPB.PointCode, pPB.PointCode),
			})
		case deltaE < 0:
			val := roundTo(deltaE, 2)
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "COUNTER_RATIO_SUSPECT", Severity: CommissioningStatusWarn, SubjectLabel: devLabel, LocationHint: loc,
				Message:         fmt.Sprintf("电表「%s」累计电量出现回退（变化 %.2f kWh，功率积分 %.1f kWh），疑似清零、溢位或寄存器解析字节序异常。", devLabel, val, integralKWh),
				Action:          fmt.Sprintf("请核实「%s」是否发生过电表复位清零，并确认寄存器大小端与倍率设置。", loc),
				EvidenceSummary: fmt.Sprintf("功率积分 %.1f kWh · 电量变化 %.2f kWh", integralKWh, val),
				MeasuredValue:   &val, Unit: "kWh", PointCodes: compactStrings(cPB.PointCode, pPB.PointCode),
			})
		default:
			ratio := deltaE / integralKWh
			if ratio < energyMinRatio || ratio > energyMaxRatio {
				val := roundTo(ratio, 2)
				res.Findings = append(res.Findings, CommissioningFinding{
					Code: "COUNTER_RATIO_SUSPECT", Severity: CommissioningStatusWarn, SubjectLabel: devLabel, LocationHint: loc,
					Message:         fmt.Sprintf("电表「%s」累计电量增量（%.1f kWh）与功率积分（%.1f kWh）比值为 %.2f，超出合理范围（0.2–5.0），疑似互感器倍率或单位不一致。", devLabel, deltaE, integralKWh, val),
					Action:          fmt.Sprintf("请核对「%s」的电流/电压互感器倍率、表计系数及采集单位换算。", loc),
					EvidenceSummary: fmt.Sprintf("功率积分 %.1f kWh · 电量增量 %.1f kWh · 比值 %.2f", integralKWh, deltaE, val),
					MeasuredValue:   &val, Unit: "倍", PointCodes: compactStrings(cPB.PointCode, pPB.PointCode),
				})
			}
		}
	}
	if evaluated == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "各电表近 24 小时累计功率积分不足 10 kWh，暂无法核对电度表计数准确性。"
		return res
	}
	res.Status = worstFindingStatus(res.Findings)
	if res.Status == CommissioningStatusPass {
		res.Summary = fmt.Sprintf("已核对 %d 块电表累计电量与有功功率积分，走势与倍率一致。", evaluated)
	} else {
		res.Summary = fmt.Sprintf("发现 %d 块电表累计电量与功率积分存在异常，请核对表计配置。", len(res.Findings))
	}
	return res
}

func integrateTrapezoidKWh(vals []float64, from, to int, pScale float64) float64 {
	prevIdx, sum := -1, 0.0
	for m := from; m <= to && m < len(vals); m++ {
		if math.IsNaN(vals[m]) {
			continue
		}
		if prevIdx >= 0 && m-prevIdx <= energyMaxPowerGapMinutes {
			p1, p2 := math.Max(0, vals[prevIdx]*pScale), math.Max(0, vals[m]*pScale)
			sum += 0.5 * (p1 + p2) * float64(m-prevIdx) / 60.0
		}
		prevIdx = m
	}
	return sum
}

func energyScaleToKWh(unit string) float64 {
	switch strings.ToLower(strings.TrimSpace(unit)) {
	case "wh":
		return 0.001
	case "mwh":
		return 1000
	default:
		return 1
	}
}

func powerScaleToKW(unit string) float64 {
	switch strings.ToLower(strings.TrimSpace(unit)) {
	case "w":
		return 0.001
	case "mw":
		return 1000
	default:
		return 1
	}
}

func checkWirelessProbeDegraded(twin planttwin.SiteTwin, idx sampleIndex, from, to time.Time) CommissioningCheckResult {
	res := CommissioningCheckResult{
		Code:     CommissioningCheckWirelessProbeDegraded,
		Title:    "无线与室温探头健康核对",
		Findings: []CommissioningFinding{},
	}
	devTypes := deviceTypeMap(twin)
	batteryByDev := make(map[string]planttwin.PointBinding)
	bindingByDevCode := make(map[string]planttwin.PointBinding, len(twin.PointBindings))
	for _, pb := range twin.PointBindings {
		devKey := strings.ToLower(pb.DeviceID)
		if pb.PointCode != "" {
			bindingByDevCode[devKey+"\x00"+strings.ToLower(pb.PointCode)] = pb
		}
		if isBatteryPoint(pb) {
			existing, exists := batteryByDev[devKey]
			if isPercentUnit(pb.Unit) && (!exists || !isPercentUnit(existing.Unit)) {
				batteryByDev[devKey] = pb
			} else if !exists && strings.TrimSpace(pb.Unit) == "" {
				batteryByDev[devKey] = pb
			}
		}
	}
	var probes []planttwin.PointBinding
	for _, pb := range twin.PointBindings {
		if isWirelessOrZonePoint(pb, parsePointMeta(pb.SourceMetadata), devTypes) {
			probes = append(probes, pb)
		}
	}
	if len(probes) == 0 {
		res.Status = CommissioningStatusInsufficientActivity
		res.Summary = "当前站点未配置无线或室内温度探头，跳过该项。"
		return res
	}
	res.CheckedCount = len(probes)
	totalMinutes := max(1, int(to.Sub(from)/time.Minute))
	for _, pb := range probes {
		meta := parsePointMeta(pb.SourceMetadata)
		// Sleep intervals within max(staleAfter, 30 min) pass; flag dropouts beyond max(2*staleAfter, 2 h).
		dropoutThreshold := max(2*meta.staleAfterDuration(), wirelessMinDropoutThreshold)
		loc := formatBindingLocation(pb, meta)
		label := deviceDisplayName(twin, pb.DeviceID, pb.DeviceCode)
		if pb.PointCode != "" {
			label = label + " · " + pb.PointCode
		}
		ds := idx.get(pb.DeviceID, pb.PointCode)
		if ds == nil {
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "PROBE_DROPOUT", Severity: CommissioningStatusFail, SubjectLabel: label, LocationHint: loc,
				Message:         fmt.Sprintf("探头「%s」在近 24 小时内未收到任何有效读数。", label),
				Action:          fmt.Sprintf("请现场检查「%s」供电电池、信号中继与网关订阅配置。", loc),
				EvidenceSummary: "近 24 小时无有效样本", PointCodes: compactStrings(pb.PointCode),
			})
			continue
		}
		unit := firstNonEmpty(ds.unit, pb.Unit)
		isCelsius := isCelsiusTempUnit(unit)
		isTemp := isCelsius || isFahrenheitTempUnit(unit) || pb.SemanticRole == planttwin.RoleZoneTemp
		checkCelsiusSentinel := isCelsius || (strings.TrimSpace(unit) == "" && pb.SemanticRole == planttwin.RoleZoneTemp)
		skipFlatline := isSignalOrVoltageUnit(unit)
		displayUnit := formatProbeUnit(unit)
		maxGapMin, validCount, sentinels, prevMin := 0, 0, 0, -1
		minVal, maxVal, lastSentinel := math.Inf(1), math.Inf(-1), 0.0
		for m, v := range ds.vals {
			if math.IsNaN(v) {
				continue
			}
			if prevMin < 0 {
				maxGapMin = max(maxGapMin, m)
			} else {
				maxGapMin = max(maxGapMin, m-prevMin)
			}
			prevMin = m
			if checkCelsiusSentinel && (v <= wirelessSentinelLowC || v >= wirelessSentinelHighC) {
				sentinels, lastSentinel = sentinels+1, v
				continue
			}
			validCount++
			minVal, maxVal = math.Min(minVal, v), math.Max(maxVal, v)
		}
		if prevMin >= 0 {
			maxGapMin = max(maxGapMin, totalMinutes-1-prevMin)
		} else {
			maxGapMin = totalMinutes
		}
		if time.Duration(maxGapMin)*time.Minute > dropoutThreshold {
			hours := roundTo(float64(maxGapMin)/60.0, 1)
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "PROBE_DROPOUT", Severity: CommissioningStatusFail, SubjectLabel: label, LocationHint: loc,
				Message:         fmt.Sprintf("探头「%s」出现长达 %.1f 小时的真实断报，已超过正常休眠窗口。", label, hours),
				Action:          fmt.Sprintf("请排查「%s」的无线信号遮挡、网关连接或电池电量。", loc),
				EvidenceSummary: fmt.Sprintf("最长断报 %.1f 小时", hours),
				MeasuredValue:   &hours, Unit: "小时", PointCodes: compactStrings(pb.PointCode),
			})
		}
		if sentinels > 0 {
			val := roundTo(lastSentinel, 1)
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "PROBE_SENTINEL", Severity: CommissioningStatusFail, SubjectLabel: label, LocationHint: loc,
				Message:         fmt.Sprintf("探头「%s」上报了 %d 次异常占位值（如 %.1f ℃），常见于探头断线或接触不良。", label, sentinels, val),
				Action:          fmt.Sprintf("请检查「%s」探头线缆接插件及传感器本体是否损坏。", loc),
				EvidenceSummary: fmt.Sprintf("占位值 %d 次 · 最近值 %.1f ℃", sentinels, val),
				MeasuredValue:   &val, Unit: "℃", PointCodes: compactStrings(pb.PointCode),
			})
		}
		if !skipFlatline && validCount >= wirelessFlatlineMinSamples && maxVal == minVal {
			val := roundTo(minVal, 2)
			valText := fmt.Sprintf("%.2f", val)
			if displayUnit != "" {
				valText = fmt.Sprintf("%.2f %s", val, displayUnit)
			}
			action := fmt.Sprintf("请现场比对「%s」实测读数并重启或更换探头。", loc)
			if isTemp {
				action = fmt.Sprintf("请现场比对「%s」周围实测温度并重启或更换探头。", loc)
			}
			res.Findings = append(res.Findings, CommissioningFinding{
				Code: "PROBE_FLATLINE", Severity: CommissioningStatusWarn, SubjectLabel: label, LocationHint: loc,
				Message:         fmt.Sprintf("探头「%s」近 24 小时至少 %d 条有效读数无变化（恒定为 %s），疑似读数卡死或缓存未刷新。", label, validCount, valText),
				Action:          action,
				EvidenceSummary: fmt.Sprintf("恒定值 %s · 样本 %d 条", valText, validCount),
				MeasuredValue:   &val, Unit: displayUnit, PointCodes: compactStrings(pb.PointCode),
			})
		}
		var battPB planttwin.PointBinding
		var hasBatt bool
		devKey := strings.ToLower(pb.DeviceID)
		if meta.BatteryPoint != "" {
			battPB, hasBatt = bindingByDevCode[devKey+"\x00"+strings.ToLower(meta.BatteryPoint)]
			if !hasBatt {
				battPB = planttwin.PointBinding{DeviceID: pb.DeviceID, PointCode: meta.BatteryPoint}
				hasBatt = true
			}
		} else if bPB, ok := batteryByDev[devKey]; ok {
			battPB, hasBatt = bPB, true
		}
		if hasBatt {
			if bDS := idx.get(pb.DeviceID, battPB.PointCode); bDS != nil && isPercentUnit(firstNonEmpty(bDS.unit, battPB.Unit)) {
				for m := len(bDS.vals) - 1; m >= 0; m-- {
					if !math.IsNaN(bDS.vals[m]) {
						if bDS.vals[m] < wirelessLowBatteryPct {
							val := roundTo(bDS.vals[m], 0)
							res.Findings = append(res.Findings, CommissioningFinding{
								Code: "PROBE_LOW_BATTERY", Severity: CommissioningStatusWarn, SubjectLabel: label, LocationHint: loc,
								Message:         fmt.Sprintf("探头「%s」剩余电量仅 %.0f%%，即将影响正常上报。", label, val),
								Action:          fmt.Sprintf("请安排维护人员为「%s」更换电池。", loc),
								EvidenceSummary: fmt.Sprintf("电池电量 %.0f%%", val),
								MeasuredValue:   &val, Unit: "%", PointCodes: compactStrings(pb.PointCode, battPB.PointCode),
							})
						}
						break
					}
				}
			}
		}
	}
	res.Status = worstFindingStatus(res.Findings)
	if res.Status == CommissioningStatusPass {
		res.Summary = fmt.Sprintf("已检查 %d 支无线或室内温度探头，通信、数值与电量均正常。", res.CheckedCount)
	} else {
		res.Summary = fmt.Sprintf("无线与室温探头核对发现 %d 项异常，请按提示排查。", len(res.Findings))
	}
	return res
}
