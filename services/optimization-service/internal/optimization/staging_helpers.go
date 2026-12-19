package optimization

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

func collectServedChillers(aux AuxiliaryUnitInput, edgesByAux map[string][]string) []string {
	seen := map[string]bool{}
	refs := make([]string, 0, len(aux.ServesChillerIDs))
	appendUnique := func(raw string) {
		clean := strings.TrimSpace(raw)
		if clean == "" {
			return
		}
		key := strings.ToLower(clean)
		if seen[key] {
			return
		}
		seen[key] = true
		refs = append(refs, clean)
	}
	for _, id := range aux.ServesChillerIDs {
		appendUnique(id)
	}
	if aux.AssetID != "" {
		for _, id := range edgesByAux[strings.ToLower(aux.AssetID)] {
			appendUnique(id)
		}
	}
	if aux.AssetCode != "" {
		for _, id := range edgesByAux[strings.ToLower(aux.AssetCode)] {
			appendUnique(id)
		}
	}
	sort.Strings(refs)
	return refs
}

func normalizeAuxiliaryAssetType(raw string) (string, bool) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case AssetTypeCHWP, "CHWP":
		return AssetTypeCHWP, true
	case AssetTypeCWP, "CWP":
		return AssetTypeCWP, true
	case AssetTypeCoolingTower:
		return AssetTypeCoolingTower, true
	default:
		return "", false
	}
}

func normalizeRunState(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "RUNNING", "ON", "ACTIVE":
		return RunStateRunning
	case "STOPPED", "OFF", "IDLE":
		return RunStateStopped
	case "STARTING":
		return RunStateStarting
	default:
		return RunStateUnknown
	}
}

func isFreshGoodObservation(quality string, sampledAt, at time.Time, maxAge time.Duration) (bool, string) {
	if sampledAt.IsZero() {
		return false, "MISSING"
	}
	sampled := sampledAt.UTC()
	ref := at.UTC()
	if sampled.After(ref) {
		return false, "FUTURE_TIMESTAMP"
	}
	q := strings.ToUpper(strings.TrimSpace(quality))
	if q == "" {
		return false, "QUALITY_UNKNOWN"
	}
	if q != "GOOD" {
		return false, "QUALITY_" + q
	}
	if ref.Sub(sampled) > maxAge {
		return false, "STALE"
	}
	return true, ""
}

func resolveFreshTemp(primary, fallback *TelemetryValue, at time.Time, maxAge time.Duration) *float64 {
	for _, candidate := range []*TelemetryValue{primary, fallback} {
		if candidate == nil {
			continue
		}
		if ok, _ := isFreshGoodObservation(candidate.Quality, candidate.SampledAt, at, maxAge); ok && finite(candidate.Value) {
			value := candidate.Value
			return &value
		}
	}
	return nil
}

func indexChillerFits(fits []ChillerFit) map[string]ChillerFit {
	indexed := make(map[string]ChillerFit, len(fits))
	for _, fit := range fits {
		key := strings.ToLower(strings.TrimSpace(fit.DeviceID))
		if key != "" {
			indexed[key] = fit
		}
	}
	return indexed
}

func matchChillerFit(unit ChillerUnitInput, fits map[string]ChillerFit) *ChillerFit {
	candidates := make([]string, 0, 4+len(unit.BoundDeviceIDs))
	candidates = append(candidates, unit.AssetID, unit.MeterDeviceID, unit.MeterSourceKey, unit.AssetCode)
	candidates = append(candidates, unit.BoundDeviceIDs...)
	for _, candidate := range candidates {
		key := strings.ToLower(strings.TrimSpace(candidate))
		if key == "" {
			continue
		}
		if fit, ok := fits[key]; ok {
			copyFit := fit
			return &copyFit
		}
	}
	return nil
}

func effectiveChillerCapacityKW(unit ChillerUnitInput, fit *ChillerFit) float64 {
	if unit.RatedCapacityKW > 0 && finite(unit.RatedCapacityKW) {
		return unit.RatedCapacityKW
	}
	if fit != nil && fit.CapacityReference != nil && fit.CapacityReference.KW > 0 && finite(fit.CapacityReference.KW) {
		return fit.CapacityReference.KW
	}
	return 0
}

func fitCapacityReferenceKW(unit ChillerUnitInput, fit ChillerFit) float64 {
	if fit.CapacityReference != nil && fit.CapacityReference.KW > 0 && finite(fit.CapacityReference.KW) {
		return fit.CapacityReference.KW
	}
	return effectiveChillerCapacityKW(unit, &fit)
}

func (chiller ChillerFit) resolveCoefficients() ([]float64, bool, bool) {
	if len(chiller.coefficients) >= 4 {
		return chiller.coefficients, chiller.withCondenser && len(chiller.coefficients) >= 5, true
	}
	if len(chiller.Coefficients) == 0 {
		return nil, false, false
	}
	intercept, ok0 := chiller.Coefficients["intercept"]
	loadRatio, ok1 := chiller.Coefficients["loadRatio"]
	loadRatioSq, ok2 := chiller.Coefficients["loadRatioSquared"]
	chwSupply, ok3 := chiller.Coefficients["chilledWaterSupplyTempC"]
	if !ok0 || !ok1 || !ok2 || !ok3 {
		return nil, false, false
	}
	cwRet, hasCond := chiller.Coefficients["condenserReturnTempC"]
	if hasCond {
		return []float64{intercept, loadRatio, loadRatioSq, chwSupply, cwRet}, true, true
	}
	return []float64{intercept, loadRatio, loadRatioSq, chwSupply}, false, true
}

func (chiller ChillerFit) safePredictCOP(loadRatio, supply float64, condenser *float64) (float64, bool) {
	coeffs, needsCondenser, ok := chiller.resolveCoefficients()
	if !ok || !finite(loadRatio) || !finite(supply) {
		return 0, false
	}
	if needsCondenser && (condenser == nil || !finite(*condenser)) {
		return 0, false
	}
	value := coeffs[0] + coeffs[1]*loadRatio + coeffs[2]*loadRatio*loadRatio + coeffs[3]*supply
	if needsCondenser {
		value += coeffs[4] * *condenser
	}
	if !finite(value) {
		return 0, false
	}
	return value, true
}

func unitDisplayName(unit ChillerUnitInput) string {
	if unit.AssetName != "" {
		return unit.AssetName
	}
	if unit.AssetCode != "" {
		return unit.AssetCode
	}
	return unit.AssetID
}

func auxDisplayName(aux AuxiliaryUnitInput) string {
	if aux.AssetName != "" {
		return aux.AssetName
	}
	if aux.AssetCode != "" {
		return aux.AssetCode
	}
	return aux.AssetID
}

func maxDuration(a, b time.Duration) time.Duration {
	if a > b {
		return a
	}
	return b
}

func cloneAssetControlLocks(src map[string]AssetControlLockInfo) map[string]AssetControlLockInfo {
	if len(src) == 0 {
		return nil
	}
	out := make(map[string]AssetControlLockInfo, len(src))
	for k, v := range src {
		normKey := strings.ToLower(strings.TrimSpace(k))
		if normKey == "" {
			continue
		}
		out[normKey] = v
	}
	return out
}

func siteControlExitDetail(snapshot StagingSnapshot) (string, bool) {
	mode := strings.ToUpper(strings.TrimSpace(snapshot.SiteControlMode))
	if mode == "" || mode == SiteControlModeRemoteAuto {
		return "", false
	}
	var detail string
	switch mode {
	case SiteControlModeManualOverride:
		detail = "站点处于手动接管（MANUAL_OVERRIDE）控制退出状态，暂停自动生成减台与节能联动建议"
	case SiteControlModeSafeShutdownExit:
		detail = "站点处于安全停机退出（SAFE_SHUTDOWN_EXIT）状态，暂停自动生成减台与节能联动建议"
	default:
		detail = fmt.Sprintf("站点当前处于 %s 非自动控制模式，暂停生成节能联动建议", mode)
	}
	if reason := strings.TrimSpace(snapshot.SiteControlReason); reason != "" {
		detail += fmt.Sprintf("（原因：%s）", reason)
	}
	return detail + "。", true
}

func lookupAssetControlLock(locks map[string]AssetControlLockInfo, assetID, assetCode string) (AssetControlLockInfo, bool) {
	if len(locks) == 0 {
		return AssetControlLockInfo{}, false
	}
	for _, ref := range []string{assetID, assetCode} {
		cleanRef := strings.TrimSpace(ref)
		if cleanRef == "" {
			continue
		}
		if info, ok := locks[strings.ToLower(cleanRef)]; ok {
			mode := strings.ToUpper(strings.TrimSpace(info.LockMode))
			if mode != "" && mode != AssetControlLockUnlocked {
				info.LockMode = mode
				return info, true
			}
		}
		for k, info := range locks {
			if strings.EqualFold(strings.TrimSpace(k), cleanRef) {
				mode := strings.ToUpper(strings.TrimSpace(info.LockMode))
				if mode != "" && mode != AssetControlLockUnlocked {
					info.LockMode = mode
					return info, true
				}
			}
		}
	}
	return AssetControlLockInfo{}, false
}

func lockReasonSuffix(reason string) string {
	clean := strings.TrimSpace(reason)
	if clean == "" {
		return ""
	}
	return "：" + clean
}

func canonicalCommandPointKey(assetRef, capability string) string {
	a := strings.ToLower(strings.TrimSpace(assetRef))
	c := strings.ToUpper(strings.TrimSpace(capability))
	if a == "" || c == "" {
		return ""
	}
	return a + "|" + c
}

func lookupCommandPointID(commandPointIDs map[string]string, assetID, assetCode, capability string) string {
	if len(commandPointIDs) == 0 {
		return ""
	}
	for _, ref := range []string{assetID, assetCode} {
		if key := canonicalCommandPointKey(ref, capability); key != "" {
			if pointID := strings.TrimSpace(commandPointIDs[key]); pointID != "" {
				return pointID
			}
		}
	}
	return ""
}
