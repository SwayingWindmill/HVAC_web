package planttwin

import (
	"encoding/json"
	"sort"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
)

// MeteringTier classifies electrical metering granularity available for optimization and FDD.
type MeteringTier string

const (
	MeteringBranchDedicated MeteringTier = "BRANCH_DEDICATED"
	// MeteringFeederCombinedAux applies when branch power metering is present and any chiller reports feeder auxiliary power.
	MeteringFeederCombinedAux MeteringTier = "FEEDER_COMBINED_AUX"
	MeteringPlantTotalOnly    MeteringTier = "PLANT_TOTAL_ONLY"
	MeteringUnmetered         MeteringTier = "UNMETERED"
)

// BranchIsolationKind describes how a chiller branch is hydraulically isolated from parallel siblings.
type BranchIsolationKind string

const (
	IsolationMotorizedWithFeedback BranchIsolationKind = "ISOLATED_WITH_FEEDBACK"
	IsolationCommandOnly           BranchIsolationKind = "ISOLATED_COMMAND_ONLY"
	IsolationUnisolatedParallel    BranchIsolationKind = "UNISOLATED_PARALLEL"
	IsolationSingleBranch          BranchIsolationKind = "SINGLE_BRANCH"
)

// ActuationTier summarizes the highest closed-loop actuation capability present on the site.
type ActuationTier string

const (
	ActuationReadOnly             ActuationTier = "READ_ONLY"
	ActuationRelayStagingOnly     ActuationTier = "RELAY_STAGING_ONLY"
	ActuationContinuousModulation ActuationTier = "CONTINUOUS_MODULATION"
)

// ThermalFeedbackCapabilities summarizes active thermal and hydraulic feedback sensors on the site.
type ThermalFeedbackCapabilities struct {
	HasZoneTemp                 bool `json:"hasZoneTemp"`
	ZoneTempPointCount          int  `json:"zoneTempPointCount"`
	HasLoopSupplyTemp           bool `json:"hasLoopSupplyTemp"`
	HasLoopReturnTemp           bool `json:"hasLoopReturnTemp"`
	HasLoopCoolingLoad          bool `json:"hasLoopCoolingLoad"`
	HasLoopWaterFlow            bool `json:"hasLoopWaterFlow"`
	ChillersWithEvapLeavingTemp int  `json:"chillersWithEvapLeavingTemp"`
}

// BranchCapability describes metering, isolation, and actuation capabilities of one active chiller branch.
type BranchCapability struct {
	AssetID                      string              `json:"assetId"`
	Code                         string              `json:"code"`
	WaterLoop                    string              `json:"waterLoop,omitempty"`
	HasActivePower               bool                `json:"hasActivePower"`
	HasRunState                  bool                `json:"hasRunState"`
	HasEvapLeavingTemp           bool                `json:"hasEvapLeavingTemp"`
	FeederAuxiliaryPowerKW       float64             `json:"feederAuxiliaryPowerKw,omitempty"`
	Isolation                    BranchIsolationKind `json:"isolation"`
	IsolatingAssetIDs            []string            `json:"isolatingAssetIds,omitempty"`
	SupportsDiscreteStaging      bool                `json:"supportsDiscreteStaging"`
	SupportsContinuousModulation bool                `json:"supportsContinuousModulation"`
}

// PlantCapabilityProfile is the deterministic capability summary derived purely from a SiteTwin.
type PlantCapabilityProfile struct {
	Metering                     MeteringTier                `json:"metering"`
	Actuation                    ActuationTier               `json:"actuation"`
	Thermal                      ThermalFeedbackCapabilities `json:"thermal"`
	Branches                     []BranchCapability          `json:"branches,omitempty"`
	UnisolatedParallelChillerIDs []string                    `json:"unisolatedParallelChillerIds,omitempty"`
	HasPlantTotalPower           bool                        `json:"hasPlantTotalPower"`
	SupportsSupplyTempSetpoint   bool                        `json:"supportsSupplyTempSetpoint"`
	SupportsPumpVFDModulation    bool                        `json:"supportsPumpVfdModulation"`
	SupportsTowerFanModulation   bool                        `json:"supportsTowerFanModulation"`
}

const defaultChilledWaterLoopKey = "__site_default_chw_loop__"

const (
	flagActivePower uint8 = 1 << iota
	flagRunState
	flagCHWLeavingTemp
	flagValveFeedback
	flagDiscrete
	flagContinuous
	flagValveCmdRoute
)

var assetTelemetryFlags = map[SemanticRole]uint8{
	RoleActivePower: flagActivePower, RoleRunState: flagRunState,
	RoleCHWLeavingTemp: flagCHWLeavingTemp, RoleValveFeedback: flagValveFeedback,
}

// DeriveCapabilities derives metering, hydraulic isolation, actuation, and thermal feedback
// capabilities deterministically from the twin's active units, graph edges, and point bindings.
func (t SiteTwin) DeriveCapabilities() PlantCapabilityProfile {
	var p PlantCapabilityProfile
	unitsByKey, chillers := make(map[string]PlantUnit, len(t.Units)), []PlantUnit(nil)
	for _, u := range t.Units {
		if key := normalizeID(u.AssetID); key != "" {
			unitsByKey[key] = u
		}
		if strings.EqualFold(strings.TrimSpace(u.AssetType), AssetTypeChiller) {
			chillers = append(chillers, u)
		}
	}
	devAssets := make(map[string][]string, len(t.DeviceBindings))
	for _, b := range t.DeviceBindings {
		if dk, ak := normalizeID(b.DeviceID), normalizeID(b.AssetID); dk != "" && ak != "" {
			devAssets[dk] = append(devAssets[dk], ak)
		}
	}

	flagsByAsset, zoneKeys, anyDiscrete := make(map[string]uint8, len(chillers)*2), make(map[string]struct{}), false
	for _, pb := range t.PointBindings {
		role := normalizeSemanticRole(pb.SemanticRole)
		subj := strings.ToUpper(strings.TrimSpace(pb.SubjectType))
		ak := normalizeID(pb.AssetID)
		isAsset := ak != "" && (subj == "" || subj == SubjectTypeAsset)
		if !strings.EqualFold(strings.TrimSpace(pb.PointType), PointTypeCommand) {
			if isAsset {
				flagsByAsset[ak] |= assetTelemetryFlags[role]
			}
			switch role {
			case RoleActivePower:
				if subj == SubjectTypeSite || (subj == "" && ak == "") {
					p.HasPlantTotalPower = true
				}
			case RoleZoneTemp:
				zoneKeys[normalizeID(pb.DeviceID)+"\x00"+strings.ToLower(strings.TrimSpace(pb.PointCode))] = struct{}{}
			case RoleSupplyWaterTemp:
				p.Thermal.HasLoopSupplyTemp = true
			case RoleReturnWaterTemp:
				p.Thermal.HasLoopReturnTemp = true
			case RoleCoolingLoad:
				p.Thermal.HasLoopCoolingLoad = true
			case RoleWaterFlow:
				p.Thermal.HasLoopWaterFlow = true
			}
			continue
		}
		if !pb.Writable {
			continue
		}
		bindRole := strings.ToUpper(strings.TrimSpace(pb.BindingRole))
		if bindRole != "" && bindRole != BindingControls {
			continue
		}
		capName, routeMask := parseCommandCapability(pb.SourceMetadata), uint8(0)
		if capName == commandmodel.CapabilityStart || capName == commandmodel.CapabilityStop ||
			capName == commandmodel.CapabilityStartUnitSequence || capName == commandmodel.CapabilityStopUnitSequence {
			routeMask |= flagDiscrete
			anyDiscrete = true
		}
		if role == RoleVFDFrequencyCommand {
			routeMask |= flagContinuous
			if targetHasPump(ak, subj, pb.DeviceID, unitsByKey, devAssets) {
				p.SupportsPumpVFDModulation = true
			}
		}
		switch capName {
		case commandmodel.CapabilitySetChilledWaterTemperatureSetpoint:
			p.SupportsSupplyTempSetpoint = true
			routeMask |= flagContinuous
		case commandmodel.CapabilitySetFanSpeed:
			p.SupportsTowerFanModulation = true
			routeMask |= flagContinuous
		case commandmodel.CapabilitySetFrequency:
			routeMask |= flagContinuous
			if targetHasPump(ak, subj, pb.DeviceID, unitsByKey, devAssets) {
				p.SupportsPumpVFDModulation = true
			}
		case commandmodel.CapabilitySetLoadLimit:
			routeMask |= flagContinuous
		case commandmodel.CapabilitySetOpening:
			routeMask |= flagValveCmdRoute
		}
		if role == RoleValveCommand {
			routeMask |= flagValveCmdRoute
		}
		if routeMask == 0 {
			continue
		}
		if isAsset {
			flagsByAsset[ak] |= routeMask
		} else if ak == "" && subj == "" {
			for _, tk := range devAssets[normalizeID(pb.DeviceID)] {
				flagsByAsset[tk] |= routeMask
			}
		}
	}

	p.Thermal.ZoneTempPointCount, p.Thermal.HasZoneTemp = len(zoneKeys), len(zoneKeys) > 0
	loopCounts, chillerLoops, displayLoop := indexChillerLoops(t.Graph, chillers)
	sort.Slice(chillers, func(i, j int) bool { return chillers[i].AssetID < chillers[j].AssetID })
	anyPower, anyAux, anyBranchCont := false, false, false
	if len(chillers) > 0 {
		p.Branches = make([]BranchCapability, 0, len(chillers))
	}
	for _, u := range chillers {
		key := normalizeID(u.AssetID)
		f := flagsByAsset[key]
		hasPower, hasEvap := f&flagActivePower != 0, f&flagCHWLeavingTemp != 0
		anyPower, anyAux = anyPower || hasPower, anyAux || u.FeederAuxiliaryPowerKW > 0
		if hasEvap {
			p.Thermal.ChillersWithEvapLeavingTemp++
		}
		var isolatingIDs []string
		hasValveFB := f&flagValveFeedback != 0
		if t.Graph != nil {
			for _, vid := range t.Graph.IsolatedBy(u.AssetID) {
				vk := normalizeID(vid)
				if vu, ok := unitsByKey[vk]; ok {
					vt := strings.ToUpper(strings.TrimSpace(vu.AssetType))
					if vt != AssetTypeIsolationValve && vt != AssetTypeMotorizedValve {
						continue
					}
				}
				isolatingIDs = append(isolatingIDs, vid)
				hasValveFB = hasValveFB || flagsByAsset[vk]&flagValveFeedback != 0
			}
			sort.Strings(isolatingIDs)
		}
		peerCount := 0
		for _, lk := range chillerLoops[key] {
			peerCount = max(peerCount, loopCounts[lk])
		}
		isolation := IsolationSingleBranch
		switch {
		case len(isolatingIDs) > 0 || hasValveFB || f&flagValveCmdRoute != 0:
			isolation = IsolationCommandOnly
			if hasValveFB {
				isolation = IsolationMotorizedWithFeedback
			}
		case peerCount >= 2:
			isolation = IsolationUnisolatedParallel
			p.UnisolatedParallelChillerIDs = append(p.UnisolatedParallelChillerIDs, u.AssetID)
		}
		hasCont := f&flagContinuous != 0
		anyBranchCont = anyBranchCont || hasCont
		p.Branches = append(p.Branches, BranchCapability{
			AssetID: u.AssetID, Code: u.AssetCode, WaterLoop: displayLoop[key],
			HasActivePower: hasPower, HasRunState: f&flagRunState != 0,
			HasEvapLeavingTemp: hasEvap, FeederAuxiliaryPowerKW: u.FeederAuxiliaryPowerKW,
			Isolation: isolation, IsolatingAssetIDs: isolatingIDs,
			SupportsDiscreteStaging: f&flagDiscrete != 0, SupportsContinuousModulation: hasCont,
		})
	}
	sort.Strings(p.UnisolatedParallelChillerIDs)
	p.Metering = MeteringUnmetered
	if anyPower {
		p.Metering = MeteringBranchDedicated
		if anyAux {
			p.Metering = MeteringFeederCombinedAux
		}
	} else if p.HasPlantTotalPower {
		p.Metering = MeteringPlantTotalOnly
	}
	p.Actuation = ActuationReadOnly
	if p.SupportsSupplyTempSetpoint || p.SupportsPumpVFDModulation || p.SupportsTowerFanModulation || anyBranchCont {
		p.Actuation = ActuationContinuousModulation
	} else if anyDiscrete {
		p.Actuation = ActuationRelayStagingOnly
	}
	return p
}

func indexChillerLoops(graph *HydraulicGraph, chillers []PlantUnit) (map[string]int, map[string][]string, map[string]string) {
	counts, loopKeys, display := make(map[string]int), make(map[string][]string, len(chillers)), make(map[string]string, len(chillers))
	for _, u := range chillers {
		key := normalizeID(u.AssetID)
		unitLoop := strings.ToUpper(strings.TrimSpace(string(u.WaterLoop)))
		var gLoops []string
		if graph != nil {
			gLoops = graph.CoolingLoopsForChiller(u.AssetID)
		}
		if len(gLoops) > 0 {
			seen := make(map[string]struct{}, len(gLoops))
			for _, gl := range gLoops {
				lk := "graph:" + normalizeID(gl)
				if _, dup := seen[lk]; !dup {
					seen[lk] = struct{}{}
					loopKeys[key] = append(loopKeys[key], lk)
					counts[lk]++
				}
			}
			display[key] = unitLoop
			if display[key] == "" {
				display[key] = gLoops[0]
			}
		} else {
			lk := defaultChilledWaterLoopKey
			if unitLoop != "" {
				lk, display[key] = "loop:"+unitLoop, unitLoop
			}
			loopKeys[key] = []string{lk}
			counts[lk]++
		}
	}
	return counts, loopKeys, display
}

func parseCommandCapability(raw json.RawMessage) commandmodel.Capability {
	if len(raw) == 0 {
		return ""
	}
	var payload struct {
		Capability string `json:"capability"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		return ""
	}
	return commandmodel.Capability(strings.ToUpper(strings.TrimSpace(payload.Capability)))
}

func targetHasPump(ak, subj, devID string, units map[string]PlantUnit, devAssets map[string][]string) bool {
	isPump := func(id string) bool {
		t := strings.ToUpper(strings.TrimSpace(units[id].AssetType))
		return t == AssetTypeChilledWaterPump || t == AssetTypeCoolingWaterPump
	}
	if ak != "" && (subj == "" || subj == SubjectTypeAsset) {
		return isPump(ak)
	}
	if ak == "" && subj == "" {
		for _, id := range devAssets[normalizeID(devID)] {
			if isPump(id) {
				return true
			}
		}
	}
	return false
}
