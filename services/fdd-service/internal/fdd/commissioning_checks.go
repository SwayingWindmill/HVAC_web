package fdd

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

type pointSourceMeta struct {
	Protocol     string          `json:"protocol"`
	Address      json.RawMessage `json:"address"`
	Register     json.RawMessage `json:"register"`
	Channel      json.RawMessage `json:"channel"`
	SlaveID      json.RawMessage `json:"slaveId"`
	SlaveAddress json.RawMessage `json:"slaveAddress"`
	UnitID       json.RawMessage `json:"unitId"`
	StaleAfterMs int64           `json:"staleAfterMs"`
	StaleSec     int64           `json:"staleAfterSeconds"`
	Wireless     bool            `json:"wireless"`
	Transport    string          `json:"transport"`
	BatteryPoint string          `json:"batteryPointCode"`
}

func parsePointMeta(raw json.RawMessage) pointSourceMeta {
	var meta pointSourceMeta
	if len(raw) == 0 {
		return meta
	}
	_ = json.Unmarshal(raw, &meta)
	return meta
}

func rawJSONLabel(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return strings.TrimSpace(s)
	}
	var n float64
	if json.Unmarshal(raw, &n) == nil && finite(n) {
		if math.Trunc(n) == n {
			return strconv.FormatInt(int64(n), 10)
		}
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	return ""
}

func (m pointSourceMeta) staleAfterDuration() time.Duration {
	if m.StaleAfterMs > 0 {
		return time.Duration(m.StaleAfterMs) * time.Millisecond
	}
	if m.StaleSec > 0 {
		return time.Duration(m.StaleSec) * time.Second
	}
	return 0
}

func (m pointSourceMeta) slaveLabel() string {
	for _, raw := range []json.RawMessage{m.SlaveID, m.SlaveAddress, m.UnitID} {
		if v := rawJSONLabel(raw); v != "" {
			return v
		}
	}
	return ""
}

func formatBindingLocation(pb planttwin.PointBinding, meta pointSourceMeta) string {
	parts := make([]string, 0, 5)
	dev := firstNonEmpty(strings.TrimSpace(pb.DeviceCode), strings.TrimSpace(pb.DeviceSourceKey))
	if dev != "" {
		parts = append(parts, "设备 "+dev)
	}
	if proto := strings.TrimSpace(meta.Protocol); proto != "" {
		parts = append(parts, proto)
	}
	if slave := meta.slaveLabel(); slave != "" {
		parts = append(parts, "从站地址 "+slave)
	}
	if addr := rawJSONLabel(meta.Address); addr != "" {
		parts = append(parts, addr)
	} else if reg := rawJSONLabel(meta.Register); reg != "" {
		parts = append(parts, "寄存器 "+reg)
	} else if ch := rawJSONLabel(meta.Channel); ch != "" {
		parts = append(parts, "通道 "+ch)
	}
	if pb.PointCode != "" {
		parts = append(parts, "测点 "+pb.PointCode)
	}
	return strings.Join(parts, " · ")
}

func unitDisplayName(unit planttwin.PlantUnit) string {
	return firstNonEmpty(firstNonEmpty(strings.TrimSpace(unit.AssetName), strings.TrimSpace(unit.AssetCode)), "未命名设备")
}

func deviceDisplayName(twin planttwin.SiteTwin, deviceID, fallback string) string {
	for _, d := range twin.Devices {
		if strings.EqualFold(d.DeviceID, deviceID) {
			if name := firstNonEmpty(strings.TrimSpace(d.DeviceCode), strings.TrimSpace(d.SourceKey)); name != "" {
				return name
			}
		}
	}
	return firstNonEmpty(strings.TrimSpace(fallback), "未命名采集终端")
}

func deviceTypeMap(twin planttwin.SiteTwin) map[string]string {
	out := make(map[string]string, len(twin.Devices))
	for _, d := range twin.Devices {
		out[strings.ToLower(d.DeviceID)] = d.DeviceType
	}
	return out
}

func normalizeUnit(unit string) string {
	return strings.ToLower(strings.TrimSpace(unit))
}

func isCelsiusTempUnit(unit string) bool {
	switch normalizeUnit(unit) {
	case "cel", "°c", "℃", "c", "degc", "deg_c", "celsius":
		return true
	default:
		return false
	}
}

func isFahrenheitTempUnit(unit string) bool {
	switch normalizeUnit(unit) {
	case "°f", "℉", "f", "degf", "deg_f", "fahrenheit":
		return true
	default:
		return false
	}
}

func isPercentUnit(unit string) bool {
	switch normalizeUnit(unit) {
	case "%", "pct", "percent":
		return true
	default:
		return false
	}
}

func isSignalOrVoltageUnit(unit string) bool {
	switch normalizeUnit(unit) {
	case "dbm", "db", "v", "mv", "kv":
		return true
	default:
		return false
	}
}

func formatProbeUnit(unit string) string {
	if isCelsiusTempUnit(unit) {
		return "℃"
	}
	return strings.TrimSpace(unit)
}

func isBatteryPoint(pb planttwin.PointBinding) bool {
	code := strings.ToLower(pb.PointCode)
	return strings.Contains(code, "battery") || strings.Contains(code, "batt")
}

func isWirelessOrZonePoint(pb planttwin.PointBinding, meta pointSourceMeta, devTypes map[string]string) bool {
	if pb.SemanticRole == planttwin.RoleZoneTemp || meta.Wireless {
		return true
	}
	transport := strings.ToLower(strings.TrimSpace(meta.Transport))
	if strings.Contains(transport, "wireless") || strings.Contains(transport, "lora") ||
		strings.Contains(transport, "zigbee") || strings.Contains(transport, "ble") {
		return true
	}
	return strings.Contains(strings.ToUpper(devTypes[strings.ToLower(pb.DeviceID)]), "WIRELESS") &&
		pb.PointType == "TELEMETRY" && !isBatteryPoint(pb)
}

func isElectricEnergyCounter(pb planttwin.PointBinding) bool {
	if strings.EqualFold(string(pb.SemanticRole), "ACTIVE_ENERGY") {
		return true
	}
	if !strings.EqualFold(pb.PointType, "COUNTER") {
		return false
	}
	unit := strings.ToLower(strings.TrimSpace(pb.Unit))
	code := strings.ToLower(strings.TrimSpace(pb.PointCode))
	if strings.Contains(code, "cooling") || strings.Contains(code, "cold") || strings.Contains(code, "heat") {
		return false
	}
	return unit == "" || unit == "kwh" || unit == "wh" || unit == "mwh"
}

// CollectCommissioningPoints returns every deduplicated (device_id, point_code) needed
// to execute the four commissioning cross-checks over a single ClickHouse WindowSamples call.
func CollectCommissioningPoints(twin planttwin.SiteTwin) []PointRef {
	seen := make(map[PointRef]bool, len(twin.PointBindings))
	refs := make([]PointRef, 0, len(twin.PointBindings))
	add := func(pb planttwin.PointBinding) {
		ref := PointRef{DeviceID: strings.TrimSpace(pb.DeviceID), Key: strings.TrimSpace(pb.PointCode)}
		if ref.DeviceID != "" && ref.Key != "" && !seen[ref] {
			seen[ref], refs = true, append(refs, ref)
		}
	}
	devTypes := deviceTypeMap(twin)
	powerDevs, wirelessDevs := make(map[string]bool), make(map[string]bool)
	batteryKeys := make(map[string]bool)
	for _, pb := range twin.PointBindings {
		meta := parsePointMeta(pb.SourceMetadata)
		switch pb.SemanticRole {
		case planttwin.RoleRunState, planttwin.RoleActivePower,
			planttwin.RoleSupplyWaterTemp, planttwin.RoleReturnWaterTemp,
			planttwin.RoleCHWLeavingTemp, planttwin.RoleCHWEnteringTemp,
			planttwin.RoleCWEnteringTemp, planttwin.RoleCWLeavingTemp:
			add(pb)
			if pb.SemanticRole == planttwin.RoleActivePower {
				powerDevs[strings.ToLower(pb.DeviceID)] = true
			}
		}
		if isWirelessOrZonePoint(pb, meta, devTypes) {
			add(pb)
			wirelessDevs[strings.ToLower(pb.DeviceID)] = true
			if meta.BatteryPoint != "" {
				batteryKeys[strings.ToLower(pb.DeviceID)+"\x00"+strings.ToLower(meta.BatteryPoint)] = true
			}
		}
	}
	for _, pb := range twin.PointBindings {
		devKey := strings.ToLower(pb.DeviceID)
		if powerDevs[devKey] && isElectricEnergyCounter(pb) {
			add(pb)
		}
		if wirelessDevs[devKey] && (isBatteryPoint(pb) || batteryKeys[devKey+"\x00"+strings.ToLower(pb.PointCode)]) {
			add(pb)
		}
	}
	sort.Slice(refs, func(i, j int) bool {
		if refs[i].DeviceID != refs[j].DeviceID {
			return refs[i].DeviceID < refs[j].DeviceID
		}
		return refs[i].Key < refs[j].Key
	})
	return refs
}

type seriesKey struct{ deviceID, key string }

type denseSeries struct {
	vals []float64
	run  []int8
	unit string
}

type sampleIndex struct {
	from    time.Time
	minutes int
	byKey   map[seriesKey]*denseSeries
}

func runStateSeriesKeys(twin planttwin.SiteTwin) map[seriesKey]bool {
	out := make(map[seriesKey]bool)
	for _, pb := range twin.PointBindings {
		if pb.SemanticRole == planttwin.RoleRunState && pb.DeviceID != "" && pb.PointCode != "" {
			out[seriesKey{deviceID: strings.ToLower(strings.TrimSpace(pb.DeviceID)), key: strings.TrimSpace(pb.PointCode)}] = true
		}
	}
	return out
}

func buildSampleIndex(samples []Sample, from, to time.Time, runKeys map[seriesKey]bool) sampleIndex {
	minutes := int(to.UTC().Sub(from.UTC()) / time.Minute)
	if minutes < 1 {
		minutes = 1
	}
	idx := sampleIndex{from: from.UTC(), minutes: minutes, byKey: make(map[seriesKey]*denseSeries, 32)}
	for _, s := range samples {
		if s.Quality != "" && s.Quality != "GOOD" {
			continue
		}
		offset := int(s.Minute.UTC().Sub(idx.from) / time.Minute)
		if offset < 0 || offset >= minutes {
			continue
		}
		k := seriesKey{deviceID: strings.ToLower(s.DeviceID), key: s.Key}
		ds := idx.byKey[k]
		if ds == nil {
			vals := make([]float64, minutes)
			for i := range vals {
				vals[i] = math.NaN()
			}
			ds = &denseSeries{vals: vals, unit: s.Unit}
			idx.byKey[k] = ds
		}
		if ds.unit == "" && s.Unit != "" {
			ds.unit = s.Unit
		}
		if s.HasNumber && finite(s.Number) {
			ds.vals[offset] = s.Number
		}
		state := int8(-1)
		if s.ValueType == "STRING" && s.Text == "RUNNING" {
			state = 1
		} else if s.ValueType == "STRING" && s.Text == "STOPPED" {
			state = 0
		} else if s.HasNumber && finite(s.Number) && (s.Number == 0 || s.Number == 1) && (s.Key == runStateKey || runKeys[k]) {
			state = int8(s.Number)
		}
		if state != -1 {
			if ds.run == nil {
				ds.run = make([]int8, minutes)
				for i := range ds.run {
					ds.run[i] = -1
				}
			}
			ds.run[offset] = state
		}
	}
	return idx
}

func (idx sampleIndex) get(deviceID, key string) *denseSeries {
	return idx.byKey[seriesKey{deviceID: strings.ToLower(deviceID), key: key}]
}

// EvaluateCommissioningInspection executes all four 24h physics cross-checks purely in memory.
func EvaluateCommissioningInspection(twin planttwin.SiteTwin, samples []Sample, windowFrom, windowTo time.Time) CommissioningInspection {
	from, to := windowFrom.UTC(), windowTo.UTC()
	idx := buildSampleIndex(samples, from, to, runStateSeriesKeys(twin))
	checks := []CommissioningCheckResult{
		checkMeterSlaveMismatch(twin, idx),
		checkSupplyReturnReversed(twin, idx),
		checkEnergyCounterStuck(twin, idx),
		checkWirelessProbeDegraded(twin, idx, from, to),
	}
	return CommissioningInspection{
		WindowFrom:    from,
		WindowTo:      to,
		OverallStatus: rollupCommissioningStatus(checks),
		Checks:        checks,
	}
}

func rollupCommissioningStatus(checks []CommissioningCheckResult) CommissioningStatus {
	var hasWarn, hasPass bool
	for _, c := range checks {
		switch c.Status {
		case CommissioningStatusFail:
			return CommissioningStatusFail
		case CommissioningStatusWarn:
			hasWarn = true
		case CommissioningStatusPass:
			hasPass = true
		}
	}
	if hasWarn {
		return CommissioningStatusWarn
	}
	if hasPass {
		return CommissioningStatusPass
	}
	return CommissioningStatusInsufficientActivity
}

func worstFindingStatus(findings []CommissioningFinding) CommissioningStatus {
	hasWarn := false
	for _, f := range findings {
		if f.Severity == CommissioningStatusFail {
			return CommissioningStatusFail
		}
		if f.Severity == CommissioningStatusWarn {
			hasWarn = true
		}
	}
	if hasWarn {
		return CommissioningStatusWarn
	}
	return CommissioningStatusPass
}

func firstRolePoint(bindings []planttwin.PointBinding) (planttwin.PointBinding, bool) {
	for _, pb := range bindings {
		if strings.TrimSpace(pb.AssetID) == "" {
			return pb, true
		}
	}
	if len(bindings) > 0 {
		return bindings[0], true
	}
	return planttwin.PointBinding{}, false
}

func canonicalPairKey(a, b string) string {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la > lb {
		la, lb = lb, la
	}
	return la + "\x00" + lb
}

func compactStrings(values ...string) []string {
	out := make([]string, 0, len(values))
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}
