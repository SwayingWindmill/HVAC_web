package planttwin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
)

type songyaxuanFixture struct {
	TenantID string `json:"tenantId"`
	Site     struct {
		ID       string `json:"id"`
		Timezone string `json:"timezone"`
	} `json:"site"`
	MeterPoints      []fixturePoint `json:"meterPoints"`
	NameplateCatalog map[string]struct {
		RatedPowerKW           *float64 `json:"ratedPowerKw"`
		RatedCapacityKW        *float64 `json:"ratedCapacityKw"`
		FeederAuxiliaryPowerKW float64  `json:"feederAuxiliaryPowerKw"`
	} `json:"nameplateCatalog"`
	Assets []struct {
		ID        string `json:"id"`
		Code      string `json:"code"`
		Name      string `json:"name"`
		Type      string `json:"type"`
		Nameplate string `json:"nameplate"`
	} `json:"assets"`
	AssetRelationships []struct {
		From string `json:"from"`
		To   string `json:"to"`
		Role string `json:"role"`
	} `json:"assetRelationships"`
	Devices []struct {
		ID         string          `json:"id"`
		SourceKey  string          `json:"sourceKey"`
		Code       string          `json:"code"`
		Type       string          `json:"type"`
		Asset      string          `json:"asset"`
		Points     json.RawMessage `json:"points"`
		MorePoints []fixturePoint  `json:"morePoints"`
	} `json:"devices"`
}

type fixturePoint struct {
	Code           string          `json:"code"`
	SourceKey      string          `json:"sourceKey"`
	SemanticRole   string          `json:"semanticRole"`
	PointType      string          `json:"pointType"`
	Unit           string          `json:"unit"`
	Writable       bool            `json:"writable"`
	Status         string          `json:"status"`
	SourceMetadata json.RawMessage `json:"sourceMetadata"`
}

func loadSongyaxuanTwin(tb testing.TB) SiteTwin {
	tb.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "deploy", "sites", "songyaxuan.site.json"))
	if err != nil {
		tb.Fatalf("read songyaxuan fixture: %v", err)
	}
	var doc songyaxuanFixture
	if err := json.Unmarshal(raw, &doc); err != nil {
		tb.Fatalf("decode songyaxuan fixture: %v", err)
	}

	assetIDByCode := make(map[string]string, len(doc.Assets))
	units := make([]PlantUnit, 0, len(doc.Assets))
	for _, a := range doc.Assets {
		assetIDByCode[a.Code] = a.ID
		u := PlantUnit{
			AssetID:   a.ID,
			AssetCode: a.Code,
			AssetName: a.Name,
			AssetType: a.Type,
		}
		if np, ok := doc.NameplateCatalog[a.Nameplate]; ok {
			u.RatedPowerKW = cloneFloatPtr(np.RatedPowerKW)
			u.RatedCapacityKW = cloneFloatPtr(np.RatedCapacityKW)
			u.FeederAuxiliaryPowerKW = np.FeederAuxiliaryPowerKW
		}
		units = append(units, u)
	}

	edges := make([]HydraulicEdge, 0, len(doc.AssetRelationships))
	for _, r := range doc.AssetRelationships {
		fromID, okFrom := assetIDByCode[r.From]
		toID, okTo := assetIDByCode[r.To]
		if !okFrom || !okTo {
			tb.Fatalf("unresolved relationship %s -> %s (%s)", r.From, r.To, r.Role)
		}
		edges = append(edges, HydraulicEdge{
			FromAssetID:      fromID,
			ToAssetID:        toID,
			RelationshipRole: r.Role,
		})
	}

	devices := make([]TwinDevice, 0, len(doc.Devices))
	var devBindings []DeviceBinding
	var ptBindings []PointBinding
	for _, dev := range doc.Devices {
		devices = append(devices, TwinDevice{
			DeviceID:   dev.ID,
			DeviceCode: dev.Code,
			DeviceType: dev.Type,
			SourceKey:  dev.SourceKey,
		})
		if dev.Asset != "" {
			role := BindingDescribes
			switch {
			case strings.HasSuffix(dev.Type, "_CONTROLLER"):
				role = BindingControls
			case dev.Type == "HVAC_POWER_METER":
				role = BindingMeters
			}
			devBindings = append(devBindings, DeviceBinding{
				AssetID:     dev.Asset,
				DeviceID:    dev.ID,
				BindingRole: role,
			})
		}

		var pts []fixturePoint
		if len(dev.Points) > 0 {
			var tmpl string
			if err := json.Unmarshal(dev.Points, &tmpl); err == nil {
				if tmpl != "meter" {
					tb.Fatalf("unknown point template %q on device %s", tmpl, dev.Code)
				}
				pts = append(pts, doc.MeterPoints...)
			} else if err := json.Unmarshal(dev.Points, &pts); err != nil {
				tb.Fatalf("decode points on device %s: %v", dev.Code, err)
			}
		}
		pts = append(pts, dev.MorePoints...)

		for _, p := range pts {
			if strings.EqualFold(strings.TrimSpace(p.Status), "INACTIVE") {
				continue
			}
			subj := SubjectTypeSite
			if dev.Asset != "" {
				subj = SubjectTypeAsset
			}
			bindRole := BindingDescribes
			if strings.EqualFold(p.PointType, PointTypeCommand) {
				bindRole = BindingControls
			} else if dev.Type == "HVAC_POWER_METER" && p.SemanticRole == string(RoleActivePower) {
				bindRole = BindingMeters
			}
			ptBindings = append(ptBindings, PointBinding{
				PointID:         dev.ID + ":" + p.Code,
				DeviceID:        dev.ID,
				DeviceCode:      dev.Code,
				DeviceSourceKey: dev.SourceKey,
				PointCode:       p.Code,
				WireSourceKey:   p.SourceKey,
				PointType:       p.PointType,
				Unit:            p.Unit,
				Writable:        p.Writable,
				SourceMetadata:  p.SourceMetadata,
				SubjectType:     subj,
				AssetID:         dev.Asset,
				BindingRole:     bindRole,
				SemanticRole:    SemanticRole(p.SemanticRole),
			})
		}
	}

	twin, err := NewSiteTwin(SiteTwin{
		Scope:          SiteScope{TenantID: doc.TenantID, SiteID: doc.Site.ID},
		Timezone:       doc.Site.Timezone,
		Units:          units,
		Devices:        devices,
		DeviceBindings: devBindings,
		PointBindings:  ptBindings,
		HydraulicEdges: edges,
	})
	if err != nil {
		tb.Fatalf("NewSiteTwin(songyaxuan): %v", err)
	}
	return twin
}

func TestDeriveCapabilitiesSongyaxuan(t *testing.T) {
	twin := loadSongyaxuanTwin(t)
	profile := twin.DeriveCapabilities()

	if profile.Metering != MeteringFeederCombinedAux {
		t.Fatalf("Metering = %q, want %q", profile.Metering, MeteringFeederCombinedAux)
	}
	if profile.Actuation != ActuationRelayStagingOnly {
		t.Fatalf("Actuation = %q, want %q", profile.Actuation, ActuationRelayStagingOnly)
	}
	if len(profile.Branches) != 4 {
		t.Fatalf("len(Branches) = %d, want 4", len(profile.Branches))
	}
	if len(profile.UnisolatedParallelChillerIDs) != 4 {
		t.Fatalf("len(UnisolatedParallelChillerIDs) = %d, want 4 (%v)", len(profile.UnisolatedParallelChillerIDs), profile.UnisolatedParallelChillerIDs)
	}
	for i, br := range profile.Branches {
		if i > 0 && br.AssetID < profile.Branches[i-1].AssetID {
			t.Fatalf("Branches not sorted by AssetID: %q before %q", profile.Branches[i-1].AssetID, br.AssetID)
		}
		if br.Isolation != IsolationUnisolatedParallel {
			t.Fatalf("branch %s Isolation = %q, want %q", br.Code, br.Isolation, IsolationUnisolatedParallel)
		}
		if !br.HasActivePower || !br.HasRunState || !br.HasEvapLeavingTemp || !br.SupportsDiscreteStaging || br.SupportsContinuousModulation {
			t.Fatalf("unexpected branch flags for %s: %+v", br.Code, br)
		}
		wantAux := 0.0
		if br.Code == "chiller-c" || br.Code == "chiller-d" {
			wantAux = 30
		}
		if br.FeederAuxiliaryPowerKW != wantAux {
			t.Fatalf("branch %s FeederAuxiliaryPowerKW = %v, want %v", br.Code, br.FeederAuxiliaryPowerKW, wantAux)
		}
	}
	if !profile.HasPlantTotalPower || profile.SupportsSupplyTempSetpoint || profile.SupportsPumpVFDModulation || profile.SupportsTowerFanModulation {
		t.Fatalf("unexpected site flags: %+v", profile)
	}
	if !profile.Thermal.HasZoneTemp || profile.Thermal.ZoneTempPointCount != 1 {
		t.Fatalf("unexpected zone temp feedback: %+v", profile.Thermal)
	}
	if !profile.Thermal.HasLoopSupplyTemp || !profile.Thermal.HasLoopReturnTemp || !profile.Thermal.HasLoopCoolingLoad || !profile.Thermal.HasLoopWaterFlow || profile.Thermal.ChillersWithEvapLeavingTemp != 4 {
		t.Fatalf("unexpected thermal feedback: %+v", profile.Thermal)
	}
}

func TestDeriveCapabilitiesModernIsolatedVFDPlant(t *testing.T) {
	valveAID := "019a0000-3000-7000-8000-000000000091"
	valveBID := "019a0000-3000-7000-8000-000000000092"
	valveA2ID := "019a0000-3000-7000-8000-000000000090"

	twin, err := NewSiteTwin(SiteTwin{
		Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
		Timezone: "Asia/Shanghai",
		Units: []PlantUnit{
			{AssetID: chillerBID, AssetCode: "chiller-b", AssetType: AssetTypeChiller, WaterLoop: WaterLoopChilledWater},
			{AssetID: chillerAID, AssetCode: "chiller-a", AssetType: AssetTypeChiller, WaterLoop: WaterLoopChilledWater},
			{AssetID: chwp1ID, AssetCode: "chwp-1", AssetType: AssetTypeChilledWaterPump, WaterLoop: WaterLoopChilledWater},
			{AssetID: tower1ID, AssetCode: "ct-1", AssetType: AssetTypeCoolingTower, WaterLoop: WaterLoopCondenserWater},
			{AssetID: chwLoopID, AssetCode: "chw-loop", AssetType: AssetTypeChilledWaterLoop},
			{AssetID: valveAID, AssetCode: "mv-a1", AssetType: AssetTypeMotorizedValve},
			{AssetID: valveA2ID, AssetCode: "mv-a2", AssetType: AssetTypeIsolationValve},
			{AssetID: valveBID, AssetCode: "mv-b1", AssetType: AssetTypeMotorizedValve},
		},
		HydraulicEdges: []HydraulicEdge{
			{FromAssetID: chillerAID, ToAssetID: chwLoopID, RelationshipRole: RelationshipServes},
			{FromAssetID: chillerBID, ToAssetID: chwLoopID, RelationshipRole: RelationshipServes},
			{FromAssetID: valveAID, ToAssetID: chillerAID, RelationshipRole: RelationshipIsolates},
			{FromAssetID: valveA2ID, ToAssetID: chillerAID, RelationshipRole: RelationshipIsolates},
			{FromAssetID: valveBID, ToAssetID: chillerBID, RelationshipRole: RelationshipIsolates},
		},
		PointBindings: []PointBinding{
			{PointID: "p-a", DeviceID: "m-a", PointCode: "kw", PointType: "TELEMETRY", SubjectType: SubjectTypeAsset, AssetID: chillerAID, SemanticRole: RoleActivePower},
			{PointID: "p-b", DeviceID: "m-b", PointCode: "kw", PointType: "TELEMETRY", SubjectType: SubjectTypeAsset, AssetID: chillerBID, SemanticRole: RoleActivePower},
			{PointID: "vf-a", DeviceID: "v-a", PointCode: "pos", PointType: "TELEMETRY", SubjectType: SubjectTypeAsset, AssetID: valveAID, SemanticRole: RoleValveFeedback},
			{PointID: "vf-b", DeviceID: "plc", PointCode: "b_valve_fb", PointType: "TELEMETRY", SubjectType: SubjectTypeAsset, AssetID: chillerBID, SemanticRole: RoleValveFeedback},
			{PointID: "sp-a", DeviceID: "plc", PointCode: "chw_sp", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingControls, SourceMetadata: json.RawMessage(`{"capability":"SET_CHILLED_WATER_TEMPERATURE_SETPOINT"}`)},
			{PointID: "st-a", DeviceID: "plc", PointCode: "start", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingControls, SourceMetadata: json.RawMessage(`{"capability":"START"}`)},
			{PointID: "pump-hz", DeviceID: "vfd-1", PointCode: "freq_cmd", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chwp1ID, BindingRole: BindingControls, SemanticRole: RoleVFDFrequencyCommand},
			{PointID: "ct-fan", DeviceID: "ct-plc", PointCode: "fan_pct", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: tower1ID, BindingRole: BindingControls, SourceMetadata: json.RawMessage(`{"capability":"SET_FAN_SPEED"}`)},
		},
	})
	if err != nil {
		t.Fatalf("NewSiteTwin: %v", err)
	}

	got := twin.DeriveCapabilities()
	if got.Metering != MeteringBranchDedicated || got.HasPlantTotalPower || got.Actuation != ActuationContinuousModulation {
		t.Fatalf("got metering=%s hasPlantTotal=%v actuation=%s", got.Metering, got.HasPlantTotalPower, got.Actuation)
	}
	if !got.SupportsSupplyTempSetpoint || !got.SupportsPumpVFDModulation || !got.SupportsTowerFanModulation {
		t.Fatalf("expected all continuous flags true: %+v", got)
	}
	if len(got.UnisolatedParallelChillerIDs) != 0 {
		t.Fatalf("expected no unisolated chillers, got %v", got.UnisolatedParallelChillerIDs)
	}
	if got.Branches[0].AssetID != chillerAID || got.Branches[0].Isolation != IsolationMotorizedWithFeedback {
		t.Fatalf("unexpected branch 0: %+v", got.Branches[0])
	}
	if !reflect.DeepEqual(got.Branches[0].IsolatingAssetIDs, []string{valveA2ID, valveAID}) {
		t.Fatalf("IsolatingAssetIDs not sorted: %v", got.Branches[0].IsolatingAssetIDs)
	}
	if !got.Branches[0].SupportsDiscreteStaging || !got.Branches[0].SupportsContinuousModulation {
		t.Fatalf("expected branch A discrete+continuous true: %+v", got.Branches[0])
	}
	if got.Branches[1].Isolation != IsolationMotorizedWithFeedback || got.Branches[1].SupportsContinuousModulation {
		t.Fatalf("unexpected branch 1: %+v", got.Branches[1])
	}
}

func TestDeriveCapabilitiesIsolationAndTierEdgeCases(t *testing.T) {
	t.Run("command-only valves without feedback", func(t *testing.T) {
		valveID := "019a0000-3000-7000-8000-000000000095"
		twin, err := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units: []PlantUnit{
				{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller},
				{AssetID: chillerBID, AssetCode: "ch-b", AssetType: AssetTypeChiller},
				{AssetID: valveID, AssetCode: "mv-a", AssetType: AssetTypeMotorizedValve},
			},
			HydraulicEdges: []HydraulicEdge{
				{FromAssetID: valveID, ToAssetID: chillerAID, RelationshipRole: RelationshipIsolates},
			},
			PointBindings: []PointBinding{
				{PointID: "cmd-open", DeviceID: "plc", PointCode: "b_open", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerBID, BindingRole: BindingControls, SourceMetadata: json.RawMessage(`{"capability":"SET_OPENING"}`)},
			},
		})
		if err != nil {
			t.Fatalf("NewSiteTwin: %v", err)
		}
		got := twin.DeriveCapabilities()
		if got.Actuation != ActuationReadOnly {
			t.Fatalf("valve SET_OPENING must not elevate to continuous modulation, got %s", got.Actuation)
		}
		if got.Branches[0].Isolation != IsolationCommandOnly || got.Branches[1].Isolation != IsolationCommandOnly {
			t.Fatalf("expected both IsolationCommandOnly, got %+v", got.Branches)
		}
	})

	t.Run("single branch and separate loops", func(t *testing.T) {
		loop2ID := "019a0000-3000-7000-8000-000000000008"
		single, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units:    []PlantUnit{{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller}},
		})
		if got := single.DeriveCapabilities(); len(got.Branches) != 1 || got.Branches[0].Isolation != IsolationSingleBranch {
			t.Fatalf("expected single branch, got %+v", got.Branches)
		}
		split, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units: []PlantUnit{
				{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller},
				{AssetID: chillerBID, AssetCode: "ch-b", AssetType: AssetTypeChiller},
				{AssetID: chwLoopID, AssetCode: "loop-1", AssetType: AssetTypeChilledWaterLoop},
				{AssetID: loop2ID, AssetCode: "loop-2", AssetType: AssetTypeChilledWaterLoop},
			},
			HydraulicEdges: []HydraulicEdge{
				{FromAssetID: chillerAID, ToAssetID: chwLoopID, RelationshipRole: RelationshipServes},
				{FromAssetID: chillerBID, ToAssetID: loop2ID, RelationshipRole: RelationshipServes},
			},
		})
		got := split.DeriveCapabilities()
		if got.Branches[0].Isolation != IsolationSingleBranch || got.Branches[1].Isolation != IsolationSingleBranch {
			t.Fatalf("expected chillers on distinct loops to be SINGLE_BRANCH, got %+v", got.Branches)
		}
	})

	t.Run("plant total only and read-only", func(t *testing.T) {
		twin, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units:    []PlantUnit{{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller}},
			PointBindings: []PointBinding{
				{PointID: "tot", DeviceID: "meter", PointCode: "kw", PointType: "TELEMETRY", SubjectType: SubjectTypeSite, SemanticRole: RoleActivePower},
				{PointID: "ro-cmd", DeviceID: "plc", PointCode: "start", PointType: PointTypeCommand, Writable: false, SubjectType: SubjectTypeAsset, AssetID: chillerAID, SourceMetadata: json.RawMessage(`{"capability":"START"}`)},
			},
		})
		got := twin.DeriveCapabilities()
		if got.Metering != MeteringPlantTotalOnly || !got.HasPlantTotalPower || got.Actuation != ActuationReadOnly {
			t.Fatalf("unexpected profile: %+v", got)
		}
	})

	t.Run("unmetered, zone dedup, fallback loop, and pump SET_FREQUENCY", func(t *testing.T) {
		twin := SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units: []PlantUnit{
				{AssetID: chillerBID, AssetCode: "ch-b", AssetType: AssetTypeChiller},
				{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller},
				{AssetID: chwp1ID, AssetCode: "chwp-1", AssetType: AssetTypeChilledWaterPump},
			},
			DeviceBindings: []DeviceBinding{{AssetID: chwp1ID, DeviceID: "pump-vfd", BindingRole: BindingControls}},
			PointBindings: []PointBinding{
				{PointID: "z1a", DeviceID: "dev-z", PointCode: "temp_1", PointType: "TELEMETRY", SubjectType: SubjectTypeSpace, SemanticRole: RoleZoneTemp},
				{PointID: "z1b", DeviceID: "DEV-Z", PointCode: "TEMP_1", PointType: "TELEMETRY", SubjectType: SubjectTypeSite, SemanticRole: RoleZoneTemp},
				{PointID: "z2", DeviceID: "dev-z", PointCode: "temp_2", PointType: "TELEMETRY", SubjectType: SubjectTypeSpace, SemanticRole: RoleZoneTemp},
				{PointID: "pf", DeviceID: "pump-vfd", PointCode: "hz", PointType: PointTypeCommand, Writable: true, SourceMetadata: json.RawMessage(`{"capability":"SET_FREQUENCY"}`)},
			},
		}
		got := twin.DeriveCapabilities()
		if got.Metering != MeteringUnmetered || got.HasPlantTotalPower {
			t.Fatalf("expected UNMETERED, got %+v", got)
		}
		if got.Thermal.ZoneTempPointCount != 2 || !got.Thermal.HasZoneTemp {
			t.Fatalf("expected 2 unique ZONE_TEMP points, got %+v", got.Thermal)
		}
		if len(got.UnisolatedParallelChillerIDs) != 2 || got.Branches[0].AssetID != chillerAID || got.Branches[0].Isolation != IsolationUnisolatedParallel {
			t.Fatalf("expected fallback default loop parallel isolation sorted by AssetID, got %+v", got)
		}
		if !got.SupportsPumpVFDModulation || got.Actuation != ActuationContinuousModulation {
			t.Fatalf("expected pump SET_FREQUENCY to enable SupportsPumpVFDModulation, got %+v", got)
		}
	})

	t.Run("chiller SET_FREQUENCY does not claim pump VFD", func(t *testing.T) {
		twin, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units:    []PlantUnit{{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller}},
			PointBindings: []PointBinding{
				{PointID: "cf", DeviceID: "ch-vfd", PointCode: "hz", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingControls, SourceMetadata: json.RawMessage(`{"capability":"SET_FREQUENCY"}`)},
			},
		})
		got := twin.DeriveCapabilities()
		if got.SupportsPumpVFDModulation || got.Actuation != ActuationContinuousModulation || !got.Branches[0].SupportsContinuousModulation {
			t.Fatalf("unexpected chiller SET_FREQUENCY result: %+v", got)
		}
	})

	t.Run("chiller RoleVFDFrequencyCommand does not claim pump VFD", func(t *testing.T) {
		twin, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units:    []PlantUnit{{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller}},
			PointBindings: []PointBinding{
				{PointID: "cf-role", DeviceID: "ch-vfd", PointCode: "hz_cmd", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingControls, SemanticRole: RoleVFDFrequencyCommand},
			},
		})
		got := twin.DeriveCapabilities()
		if got.SupportsPumpVFDModulation || got.Actuation != ActuationContinuousModulation || !got.Branches[0].SupportsContinuousModulation {
			t.Fatalf("unexpected chiller RoleVFDFrequencyCommand result: %+v", got)
		}
	})

	t.Run("read-only valve command and DESCRIBES commands are ignored", func(t *testing.T) {
		twin, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units: []PlantUnit{
				{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller},
				{AssetID: chwp1ID, AssetCode: "chwp-1", AssetType: AssetTypeChilledWaterPump},
				{AssetID: tower1ID, AssetCode: "ct-1", AssetType: AssetTypeCoolingTower},
			},
			PointBindings: []PointBinding{
				{PointID: "ro-valve", DeviceID: "plc", PointCode: "v_cmd", PointType: PointTypeCommand, Writable: false, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingControls, SemanticRole: RoleValveCommand},
				{PointID: "desc-valve", DeviceID: "plc", PointCode: "v_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingDescribes, SemanticRole: RoleValveCommand},
				{PointID: "desc-start", DeviceID: "plc", PointCode: "start_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingDescribes, SourceMetadata: json.RawMessage(`{"capability":"START"}`)},
				{PointID: "desc-sp", DeviceID: "plc", PointCode: "sp_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingDescribes, SourceMetadata: json.RawMessage(`{"capability":"SET_CHILLED_WATER_TEMPERATURE_SETPOINT"}`)},
				{PointID: "desc-fan", DeviceID: "ct-plc", PointCode: "fan_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: tower1ID, BindingRole: BindingDescribes, SourceMetadata: json.RawMessage(`{"capability":"SET_FAN_SPEED"}`)},
				{PointID: "desc-vfd", DeviceID: "vfd", PointCode: "hz_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chwp1ID, BindingRole: BindingDescribes, SemanticRole: RoleVFDFrequencyCommand},
				{PointID: "desc-freq", DeviceID: "vfd", PointCode: "freq_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chwp1ID, BindingRole: BindingDescribes, SourceMetadata: json.RawMessage(`{"capability":"SET_FREQUENCY"}`)},
				{PointID: "desc-open", DeviceID: "plc", PointCode: "open_desc", PointType: PointTypeCommand, Writable: true, SubjectType: SubjectTypeAsset, AssetID: chillerAID, BindingRole: BindingDescribes, SourceMetadata: json.RawMessage(`{"capability":"SET_OPENING"}`)},
			},
		})
		got := twin.DeriveCapabilities()
		if got.Actuation != ActuationReadOnly || got.SupportsSupplyTempSetpoint || got.SupportsPumpVFDModulation || got.SupportsTowerFanModulation {
			t.Fatalf("expected non-controls/read-only commands ignored, got %+v", got)
		}
		if got.Branches[0].Isolation != IsolationSingleBranch || got.Branches[0].SupportsDiscreteStaging || got.Branches[0].SupportsContinuousModulation {
			t.Fatalf("expected branch unaffected by read-only/DESCRIBES commands, got %+v", got.Branches[0])
		}
	})

	t.Run("isolated pump-only meter does not count as plant total power", func(t *testing.T) {
		twin, _ := NewSiteTwin(SiteTwin{
			Scope:    SiteScope{TenantID: testTenantID, SiteID: testSiteID},
			Timezone: "Asia/Shanghai",
			Units: []PlantUnit{
				{AssetID: chillerAID, AssetCode: "ch-a", AssetType: AssetTypeChiller},
				{AssetID: chwp1ID, AssetCode: "chwp-1", AssetType: AssetTypeChilledWaterPump},
			},
			PointBindings: []PointBinding{
				{PointID: "pump-kw", DeviceID: "m-pump", PointCode: "kw", PointType: "TELEMETRY", SubjectType: SubjectTypeAsset, AssetID: chwp1ID, BindingRole: BindingMeters, SemanticRole: RoleActivePower},
			},
		})
		got := twin.DeriveCapabilities()
		if got.HasPlantTotalPower || got.Metering != MeteringUnmetered {
			t.Fatalf("expected pump-only meter excluded from plant total, got %+v", got)
		}
	})
}

func TestParseCommandCapability(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want commandmodel.Capability
	}{
		{"empty", ``, ""},
		{"null", `null`, ""},
		{"nested only", `{"meta":{"capability":"START"}}`, ""},
		{"nested before top-level", `{"audit":{"capability":"START"},"capability":"STOP"}`, commandmodel.CapabilityStop},
		{"duplicate keys last wins", `{"capability":"START","capability":"STOP"}`, commandmodel.CapabilityStop},
		{"malformed json", `{bad "capability":"START"}`, ""},
		{"non-object json", `[{"capability":"START"}]`, ""},
		{"case-insensitive top-level", `{"Capability":"START","extra":{"capability":"STOP"}}`, commandmodel.CapabilityStart},
		{"trimmed uppercase", `{"capability":"  start  "}`, commandmodel.CapabilityStart},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseCommandCapability(json.RawMessage(tc.raw)); got != tc.want {
				t.Fatalf("parseCommandCapability(%s) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}

var capabilityBenchmarkSink PlantCapabilityProfile

func BenchmarkDeriveCapabilitiesSongyaxuan(b *testing.B) {
	twin := loadSongyaxuanTwin(b)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		capabilityBenchmarkSink = twin.DeriveCapabilities()
	}
}
