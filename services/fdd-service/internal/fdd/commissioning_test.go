package fdd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
)

type commissioningMemoryStore struct {
	*memoryStore
	inspections []CommissioningInspection
}

func (s *commissioningMemoryStore) InsertCommissioningInspection(_ context.Context, inspection CommissioningInspection) error {
	s.inspections = append(s.inspections, inspection)
	return nil
}

func (s *commissioningMemoryStore) LatestCommissioningInspection(_ context.Context, tenantID, siteID string) (CommissioningInspection, bool, error) {
	for i := len(s.inspections) - 1; i >= 0; i-- {
		ins := s.inspections[i]
		if ins.TenantID == tenantID && ins.SiteID == siteID {
			return ins, true, nil
		}
	}
	return CommissioningInspection{}, false, nil
}

func ptrFloat(v float64) *float64 { return &v }

func songyaxuanCommissioningTwin() planttwin.SiteTwin {
	ratedChiller := 127.5
	meta := func(proto string, slave int, addr string, wireless bool, batt string, staleMs int64) json.RawMessage {
		if wireless {
			raw, _ := json.Marshal(struct {
				Protocol     string `json:"protocol"`
				Address      string `json:"address"`
				Wireless     bool   `json:"wireless"`
				BatteryPoint string `json:"batteryPointCode,omitempty"`
				StaleAfterMs int64  `json:"staleAfterMs,omitempty"`
			}{proto, addr, true, batt, staleMs})
			return raw
		}
		raw, _ := json.Marshal(struct {
			Protocol string `json:"protocol"`
			SlaveID  int    `json:"slaveId"`
			Address  string `json:"address"`
		}{proto, slave, addr})
		return raw
	}
	ch1 := "01a14000-3000-7000-8000-000000000001"
	ch2 := "01a14000-3000-7000-8000-000000000002"
	m1 := "01a14000-4000-7000-8000-000000000003"
	m2 := "01a14000-4000-7000-8000-000000000004"
	tMod := "01a14000-4000-7000-8000-000000000001"
	wDev := "01a14000-4000-7000-8000-000000000020"
	twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
		Scope: planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
		Units: []planttwin.PlantUnit{
			{AssetID: ch1, AssetCode: "chiller-a", AssetName: "A 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: &ratedChiller},
			{AssetID: ch2, AssetCode: "chiller-b", AssetName: "B 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: &ratedChiller},
		},
		Devices: []planttwin.TwinDevice{
			{DeviceID: m1, DeviceCode: "meter-uid4", DeviceType: "HVAC_POWER_METER"},
			{DeviceID: m2, DeviceCode: "meter-uid3", DeviceType: "HVAC_POWER_METER"},
			{DeviceID: tMod, DeviceCode: "temperature-uid20", DeviceType: "TEMPERATURE_MODULE"},
			{DeviceID: wDev, DeviceCode: "hall-wireless-probe", DeviceType: "WIRELESS_TEMP_SENSOR"},
		},
		PointBindings: []planttwin.PointBinding{
			{PointID: "p-run-1", DeviceID: m1, DeviceCode: "meter-uid4", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState, SourceMetadata: meta("Modbus-RTU", 4, "保持寄存器 10", false, "", 0)},
			{PointID: "p-kw-1", DeviceID: m1, DeviceCode: "meter-uid4", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower, SourceMetadata: meta("Modbus-RTU", 4, "保持寄存器 20", false, "", 0)},
			{PointID: "p-kwh-1", DeviceID: m1, DeviceCode: "meter-uid4", PointCode: "energy_total", PointType: "COUNTER", Unit: "kWh", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SourceMetadata: meta("Modbus-RTU", 4, "保持寄存器 60", false, "", 0)},
			{PointID: "p-run-2", DeviceID: m2, DeviceCode: "meter-uid3", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState, SourceMetadata: meta("Modbus-RTU", 3, "保持寄存器 10", false, "", 0)},
			{PointID: "p-kw-2", DeviceID: m2, DeviceCode: "meter-uid3", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower, SourceMetadata: meta("Modbus-RTU", 3, "保持寄存器 20", false, "", 0)},
			{PointID: "p-kwh-2", DeviceID: m2, DeviceCode: "meter-uid3", PointCode: "energy_total", PointType: "COUNTER", Unit: "kWh", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SourceMetadata: meta("Modbus-RTU", 3, "保持寄存器 60", false, "", 0)},
			{PointID: "p-sup", DeviceID: tMod, DeviceCode: "temperature-uid20", PointCode: "t18", PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeSite, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleSupplyWaterTemp, SourceMetadata: meta("Modbus-RTU", 20, "UID20 输入寄存器 30418", false, "", 0)},
			{PointID: "p-ret", DeviceID: tMod, DeviceCode: "temperature-uid20", PointCode: "t16", PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeSite, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleReturnWaterTemp, SourceMetadata: meta("Modbus-RTU", 20, "UID20 输入寄存器 30416", false, "", 0)},
			{PointID: "p-zone", DeviceID: wDev, DeviceCode: "hall-wireless-probe", PointCode: "t53", PointType: "TELEMETRY", Unit: "Cel", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleZoneTemp, SourceMetadata: meta("LoRaWAN", 0, "通道 53", true, "battery_pct", 1800000)},
			{PointID: "p-batt", DeviceID: wDev, DeviceCode: "hall-wireless-probe", PointCode: "battery_pct", PointType: "TELEMETRY", Unit: "%", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes},
		},
	})
	if err != nil {
		panic(err)
	}
	return twin
}

func buildSongyaxuanSamples(from time.Time, swapMeters, swapSupRet, freezeCounter, degradeProbe bool) []Sample {
	m1 := "01a14000-4000-7000-8000-000000000003"
	m2 := "01a14000-4000-7000-8000-000000000004"
	tMod := "01a14000-4000-7000-8000-000000000001"
	wDev := "01a14000-4000-7000-8000-000000000020"
	samples := make([]Sample, 0, 1440*10)
	e1, e2 := 1000.0, 2000.0
	for m := 0; m < 1440; m++ {
		ts := from.Add(time.Duration(m) * time.Minute)
		r1 := m >= 120 && m < 720
		r2 := m >= 600 && m < 1200
		p1, p2 := 0.0, 0.0
		if r1 {
			p1 = 92.0
		}
		if r2 {
			p2 = 84.0
		}
		mp1, mp2 := p1, p2
		if swapMeters {
			mp1, mp2 = p2, p1
		}
		if !freezeCounter {
			e1 += mp1 / 60.0
		}
		e2 += mp2 / 60.0
		runText := func(on bool) string {
			if on {
				return "RUNNING"
			}
			return "STOPPED"
		}
		sup, ret := 7.2, 9.4
		if swapSupRet {
			sup, ret = 9.4, 7.2
		}
		samples = append(samples,
			Sample{DeviceID: m1, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: runText(r1)},
			Sample{DeviceID: m1, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: mp1, HasNumber: true},
			Sample{DeviceID: m1, Key: "energy_total", Minute: ts, PointType: "COUNTER", ValueType: "NUMBER", Unit: "kWh", Quality: "GOOD", Number: e1, HasNumber: true},
			Sample{DeviceID: m2, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: runText(r2)},
			Sample{DeviceID: m2, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: mp2, HasNumber: true},
			Sample{DeviceID: m2, Key: "energy_total", Minute: ts, PointType: "COUNTER", ValueType: "NUMBER", Unit: "kWh", Quality: "GOOD", Number: e2, HasNumber: true},
			Sample{DeviceID: tMod, Key: "t18", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD", Number: sup, HasNumber: true},
			Sample{DeviceID: tMod, Key: "t16", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD", Number: ret, HasNumber: true},
		)
		if (!degradeProbe || m < 300 || m >= 540) && m%15 == 0 {
			temp := 24.0 + 0.5*math.Sin(float64(m)/60.0)
			if degradeProbe && m == 600 {
				temp = 85.0
			}
			samples = append(samples, Sample{DeviceID: wDev, Key: "t53", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "Cel", Quality: "GOOD", Number: temp, HasNumber: true})
		}
		if m%60 == 0 {
			batt := 86.0
			if degradeProbe {
				batt = 14.0
			}
			samples = append(samples, Sample{DeviceID: wDev, Key: "battery_pct", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "%", Quality: "GOOD", Number: batt, HasNumber: true})
		}
	}
	return samples
}

func checkByCode(t *testing.T, ins CommissioningInspection, code CommissioningCheckCode) CommissioningCheckResult {
	t.Helper()
	for _, c := range ins.Checks {
		if c.Code == code {
			return c
		}
	}
	t.Fatalf("missing check %s in %+v", code, ins.Checks)
	return CommissioningCheckResult{}
}

func TestSongyaxuanCommissioningReplay(t *testing.T) {
	from := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	to := from.Add(24 * time.Hour)
	twin := songyaxuanCommissioningTwin()

	t.Run("normal site passes all four checks", func(t *testing.T) {
		ins := EvaluateCommissioningInspection(twin, buildSongyaxuanSamples(from, false, false, false, false), from, to)
		if ins.OverallStatus != CommissioningStatusPass {
			t.Fatalf("overallStatus = %s, want PASS; checks=%+v", ins.OverallStatus, ins.Checks)
		}
		for _, c := range ins.Checks {
			if c.Status != CommissioningStatusPass {
				t.Fatalf("check %s = %s (%s), want PASS", c.Code, c.Status, c.Summary)
			}
		}
	})

	t.Run("swapped chiller 1 and 2 meters triggers METER_SLAVE_MISMATCH", func(t *testing.T) {
		ins := EvaluateCommissioningInspection(twin, buildSongyaxuanSamples(from, true, false, false, false), from, to)
		if ins.OverallStatus != CommissioningStatusFail {
			t.Fatalf("overallStatus = %s, want FAIL", ins.OverallStatus)
		}
		chk := checkByCode(t, ins, CommissioningCheckMeterSlaveMismatch)
		if chk.Status != CommissioningStatusFail || len(chk.Findings) != 1 {
			t.Fatalf("expected 1 METER_SLAVE_MISMATCH finding, got %+v", chk)
		}
		if chk.Findings[0].PeerCorrelation == nil || *chk.Findings[0].PeerCorrelation < 0.75 {
			t.Fatalf("expected high peer correlation, got %+v", chk.Findings[0])
		}
	})

	t.Run("swapped header supply and return temps triggers SUPPLY_RETURN_REVERSED", func(t *testing.T) {
		ins := EvaluateCommissioningInspection(twin, buildSongyaxuanSamples(from, false, true, false, false), from, to)
		chk := checkByCode(t, ins, CommissioningCheckSupplyReturnReversed)
		if chk.Status != CommissioningStatusFail || len(chk.Findings) != 1 {
			t.Fatalf("expected SUPPLY_RETURN_REVERSED FAIL, got %+v", chk)
		}
		if len(chk.Findings[0].PointCodes) != 2 {
			t.Fatalf("expected both point codes named, got %+v", chk.Findings[0])
		}
	})

	t.Run("frozen energy counter triggers COUNTER_FROZEN", func(t *testing.T) {
		ins := EvaluateCommissioningInspection(twin, buildSongyaxuanSamples(from, false, false, true, false), from, to)
		chk := checkByCode(t, ins, CommissioningCheckEnergyCounterStuck)
		if chk.Status != CommissioningStatusFail || len(chk.Findings) != 1 || chk.Findings[0].Code != "COUNTER_FROZEN" {
			t.Fatalf("expected COUNTER_FROZEN FAIL, got %+v", chk)
		}
	})

	t.Run("4h wireless dropout and 85C sentinel triggers WIRELESS_PROBE_DEGRADED", func(t *testing.T) {
		ins := EvaluateCommissioningInspection(twin, buildSongyaxuanSamples(from, false, false, false, true), from, to)
		chk := checkByCode(t, ins, CommissioningCheckWirelessProbeDegraded)
		if chk.Status != CommissioningStatusFail {
			t.Fatalf("expected WIRELESS_PROBE_DEGRADED FAIL, got %+v", chk)
		}
		codes := map[string]bool{}
		for _, f := range chk.Findings {
			codes[f.Code] = true
		}
		if !codes["PROBE_DROPOUT"] || !codes["PROBE_SENTINEL"] || !codes["PROBE_LOW_BATTERY"] {
			t.Fatalf("expected dropout, sentinel, and low battery findings, got %+v", chk.Findings)
		}
	})
}

func TestCommissioningInsufficientActivityAndHTTP(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	from := now.Add(-24 * time.Hour)
	twin := songyaxuanCommissioningTwin()

	empty := EvaluateCommissioningInspection(twin, nil, from, now)
	if checkByCode(t, empty, CommissioningCheckMeterSlaveMismatch).Status != CommissioningStatusInsufficientActivity {
		t.Fatalf("expected INSUFFICIENT_ACTIVITY with zero transitions, got %+v", empty.Checks)
	}

	fixture := newAuthFixture(t, now)
	store := &commissioningMemoryStore{memoryStore: newStore()}
	loader, err := planttwin.NewStaticLoader(twin)
	if err != nil {
		t.Fatal(err)
	}
	samples := buildSongyaxuanSamples(from, false, false, false, false)
	svc, err := NewService(store, loader, &loopEvidence{samples: samples}, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewHTTPHandler(svc, fixture.config())
	if err != nil {
		t.Fatal(err)
	}

	readToken := fixture.context(t, testGatewaySPIFFE, ReadAction, songyaxuanTenant, songyaxuanSite)
	getReq := presentedBy(httptest.NewRequest(http.MethodGet, "/v1/sites/"+songyaxuanSite+"/commissioning/latest", nil), testGatewaySPIFFE)
	getReq.Header.Set(ContextHeader, readToken)
	if rec := serve(handler, getReq); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 before first inspection, got %d: %s", rec.Code, rec.Body.String())
	}

	writeToken := fixture.context(t, testGatewaySPIFFE, WriteAction, songyaxuanTenant, songyaxuanSite)
	postReq := presentedBy(httptest.NewRequest(http.MethodPost, "/v1/sites/"+songyaxuanSite+"/commissioning/inspect", bytes.NewBufferString(`{}`)), testGatewaySPIFFE)
	postReq.Header.Set(ContextHeader, writeToken)
	postRec := serve(handler, postReq)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 on inspect, got %d: %s", postRec.Code, postRec.Body.String())
	}
	var created CommissioningInspection
	if err := json.Unmarshal(postRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.OverallStatus != CommissioningStatusPass || len(store.inspections) != 1 {
		t.Fatalf("unexpected created inspection: %+v stored=%d", created, len(store.inspections))
	}

	getReq2 := presentedBy(httptest.NewRequest(http.MethodGet, "/v1/sites/"+songyaxuanSite+"/commissioning/latest", nil), testGatewaySPIFFE)
	getReq2.Header.Set(ContextHeader, readToken)
	getRec2 := serve(handler, getReq2)
	if getRec2.Code != http.StatusOK {
		t.Fatalf("expected 200 on latest, got %d: %s", getRec2.Code, getRec2.Body.String())
	}
}

func TestCommissioningReviewRegressions(t *testing.T) {
	from := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	to := from.Add(24 * time.Hour)

	t.Run("wireless unit filtering skips non-celsius sentinels, voltage batteries, and signal flatline", func(t *testing.T) {
		wDev := "01a14000-4000-7000-8000-000000000021"
		wDev2 := "01a14000-4000-7000-8000-000000000022"
		battMeta := json.RawMessage(`{"protocol":"LoRaWAN","wireless":true,"batteryPointCode":"battery_voltage","staleAfterMs":1800000}`)
		zoneMeta := json.RawMessage(`{"protocol":"LoRaWAN","wireless":true,"staleAfterMs":1800000}`)
		twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
			Scope: planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
			Devices: []planttwin.TwinDevice{
				{DeviceID: wDev, DeviceCode: "env-node-1", DeviceType: "WIRELESS_ENV_SENSOR"},
				{DeviceID: wDev2, DeviceCode: "temp-node-2", DeviceType: "WIRELESS_TEMP_SENSOR"},
			},
			PointBindings: []planttwin.PointBinding{
				{PointID: "p-rh", DeviceID: wDev, DeviceCode: "env-node-1", PointCode: "humidity", PointType: "TELEMETRY", Unit: "%RH", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SourceMetadata: battMeta},
				{PointID: "p-rh-flat", DeviceID: wDev, DeviceCode: "env-node-1", PointCode: "humidity_flat", PointType: "TELEMETRY", Unit: "%RH", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SourceMetadata: zoneMeta},
				{PointID: "p-rssi", DeviceID: wDev, DeviceCode: "env-node-1", PointCode: "rssi", PointType: "TELEMETRY", Unit: "dBm", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SourceMetadata: zoneMeta},
				{PointID: "p-f", DeviceID: wDev, DeviceCode: "env-node-1", PointCode: "temp_f", PointType: "TELEMETRY", Unit: "°F", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleZoneTemp, SourceMetadata: zoneMeta},
				{PointID: "p-bv", DeviceID: wDev, DeviceCode: "env-node-1", PointCode: "battery_voltage", PointType: "TELEMETRY", Unit: "V", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes},
				{PointID: "p-c", DeviceID: wDev2, DeviceCode: "temp-node-2", PointCode: "temp_c", PointType: "TELEMETRY", Unit: "°C", SubjectType: planttwin.SubjectTypeSpace, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleZoneTemp, SourceMetadata: zoneMeta},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		var samples []Sample
		for m := 0; m < 1440; m += 15 {
			ts := from.Add(time.Duration(m) * time.Minute)
			tempC := 23.0 + 0.5*math.Sin(float64(m)/60.0)
			if m == 600 {
				tempC = 85.0
			}
			samples = append(samples,
				Sample{DeviceID: wDev, Key: "humidity", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "%RH", Quality: "GOOD", Number: 90.0 + float64((m/15)%2), HasNumber: true},
				Sample{DeviceID: wDev, Key: "humidity_flat", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "%RH", Quality: "GOOD", Number: 52.0, HasNumber: true},
				Sample{DeviceID: wDev, Key: "rssi", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "dBm", Quality: "GOOD", Number: -65.0, HasNumber: true},
				Sample{DeviceID: wDev, Key: "temp_f", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "°F", Quality: "GOOD", Number: 86.0 + float64((m/15)%3), HasNumber: true},
				Sample{DeviceID: wDev, Key: "battery_voltage", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "V", Quality: "GOOD", Number: 3.6, HasNumber: true},
				Sample{DeviceID: wDev2, Key: "temp_c", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "°C", Quality: "GOOD", Number: tempC, HasNumber: true},
			)
		}
		ins := EvaluateCommissioningInspection(twin, samples, from, to)
		chk := checkByCode(t, ins, CommissioningCheckWirelessProbeDegraded)
		if chk.Status != CommissioningStatusFail {
			t.Fatalf("expected FAIL from 85°C probe, got %+v", chk)
		}
		var sentinelCount, flatlineCount int
		for _, f := range chk.Findings {
			switch f.Code {
			case "PROBE_LOW_BATTERY":
				t.Fatalf("unexpected low-battery warning on 3.6V battery: %+v", f)
			case "PROBE_SENTINEL":
				sentinelCount++
				if f.Unit != "℃" || f.PointCodes[0] != "temp_c" {
					t.Fatalf("unexpected sentinel finding: %+v", f)
				}
			case "PROBE_FLATLINE":
				flatlineCount++
				if f.Unit != "%RH" || f.PointCodes[0] != "humidity_flat" {
					t.Fatalf("unexpected flatline finding: %+v", f)
				}
				if strings.Contains(f.Message, "连续") || !strings.Contains(f.Message, "至少") {
					t.Fatalf("expected non-contiguous flatline wording, got %q", f.Message)
				}
			}
		}
		if sentinelCount != 1 || flatlineCount != 1 {
			t.Fatalf("expected 1 sentinel (temp_c) and 1 flatline (humidity_flat), got %+v", chk.Findings)
		}
	})

	t.Run("synchronous runs with unbound or offline meter do not emit METER_SLAVE_MISMATCH", func(t *testing.T) {
		ch1 := "01a14000-3000-7000-8000-000000000011"
		ch2 := "01a14000-3000-7000-8000-000000000012"
		m1 := "01a14000-4000-7000-8000-000000000013"
		m2 := "01a14000-4000-7000-8000-000000000014"
		for _, mode := range []string{"unbound", "offline"} {
			bindings := []planttwin.PointBinding{
				{PointID: "r1", DeviceID: m1, DeviceCode: "m1", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "r2", DeviceID: m2, DeviceCode: "m2", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "p2", DeviceID: m2, DeviceCode: "m2", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
			}
			if mode == "offline" {
				bindings = append(bindings, planttwin.PointBinding{PointID: "p1", DeviceID: m1, DeviceCode: "m1", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower})
			}
			twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
				Scope: planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
				Units: []planttwin.PlantUnit{
					{AssetID: ch1, AssetCode: "ch-a", AssetName: "A 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(100)},
					{AssetID: ch2, AssetCode: "ch-b", AssetName: "B 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(100)},
				},
				Devices: []planttwin.TwinDevice{
					{DeviceID: m1, DeviceCode: "m1", DeviceType: "HVAC_POWER_METER"},
					{DeviceID: m2, DeviceCode: "m2", DeviceType: "HVAC_POWER_METER"},
				},
				PointBindings: bindings,
			})
			if err != nil {
				t.Fatal(err)
			}
			var samples []Sample
			for m := 0; m < 1440; m++ {
				ts := from.Add(time.Duration(m) * time.Minute)
				on := m >= 120 && m < 720
				st, p2 := "STOPPED", 0.0
				if on {
					st, p2 = "RUNNING", 85.0
				}
				samples = append(samples,
					Sample{DeviceID: m1, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: st},
					Sample{DeviceID: m2, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: st},
					Sample{DeviceID: m2, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: p2, HasNumber: true},
				)
				if mode == "offline" {
					samples = append(samples, Sample{DeviceID: m1, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: 0, HasNumber: true})
				}
			}
			chk := checkByCode(t, EvaluateCommissioningInspection(twin, samples, from, to), CommissioningCheckMeterSlaveMismatch)
			if chk.Status != CommissioningStatusPass || len(chk.Findings) != 0 {
				t.Fatalf("mode=%s: expected PASS with 0 findings, got %+v", mode, chk)
			}
		}
	})

	t.Run("W-unit power meters and custom numeric run_state bindings match kW behavior", func(t *testing.T) {
		ch1 := "01a14000-3000-7000-8000-000000000031"
		ch2 := "01a14000-3000-7000-8000-000000000032"
		m1 := "01a14000-4000-7000-8000-000000000033"
		m2 := "01a14000-4000-7000-8000-000000000034"
		twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
			Scope: planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
			Units: []planttwin.PlantUnit{
				{AssetID: ch1, AssetCode: "ch-a", AssetName: "A 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(120)},
				{AssetID: ch2, AssetCode: "ch-b", AssetName: "B 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(120)},
			},
			Devices: []planttwin.TwinDevice{
				{DeviceID: m1, DeviceCode: "m1", DeviceType: "HVAC_POWER_METER"},
				{DeviceID: m2, DeviceCode: "m2", DeviceType: "HVAC_POWER_METER"},
			},
			PointBindings: []planttwin.PointBinding{
				{PointID: "r1", DeviceID: m1, DeviceCode: "m1", PointCode: "compressor_status", PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "p1", DeviceID: m1, DeviceCode: "m1", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "W", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
				{PointID: "r2", DeviceID: m2, DeviceCode: "m2", PointCode: "compressor_status", PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "p2", DeviceID: m2, DeviceCode: "m2", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "W", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		build := func(swap bool) []Sample {
			samples := make([]Sample, 0, 1440*4)
			for m := 0; m < 1440; m++ {
				ts := from.Add(time.Duration(m) * time.Minute)
				r1, r2 := 0.0, 0.0
				p1, p2 := 0.0, 0.0
				if m >= 120 && m < 720 {
					r1, p1 = 1.0, 92000.0
				}
				if m >= 600 && m < 1200 {
					r2, p2 = 1.0, 84000.0
				}
				if swap {
					p1, p2 = p2, p1
				}
				samples = append(samples,
					Sample{DeviceID: m1, Key: "compressor_status", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Quality: "GOOD", Number: r1, HasNumber: true},
					Sample{DeviceID: m1, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "W", Quality: "GOOD", Number: p1, HasNumber: true},
					Sample{DeviceID: m2, Key: "compressor_status", Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Quality: "GOOD", Number: r2, HasNumber: true},
					Sample{DeviceID: m2, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "W", Quality: "GOOD", Number: p2, HasNumber: true},
				)
			}
			return samples
		}
		passChk := checkByCode(t, EvaluateCommissioningInspection(twin, build(false), from, to), CommissioningCheckMeterSlaveMismatch)
		if passChk.Status != CommissioningStatusPass {
			t.Fatalf("expected PASS for aligned W-unit meters, got %+v", passChk)
		}
		failChk := checkByCode(t, EvaluateCommissioningInspection(twin, build(true), from, to), CommissioningCheckMeterSlaveMismatch)
		if failChk.Status != CommissioningStatusFail || len(failChk.Findings) != 1 {
			t.Fatalf("expected FAIL for swapped W-unit meters, got %+v", failChk)
		}
		if failChk.Findings[0].MeasuredValue == nil || *failChk.Findings[0].MeasuredValue > 150 {
			t.Fatalf("expected measured net power scaled to kW, got %+v", failChk.Findings[0])
		}
		// Standby 50 W must not look running when rated power is 120 kW.
		idx := buildSampleIndex([]Sample{
			{DeviceID: m1, Key: powerTotalKey, Minute: from, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "W", Quality: "GOOD", Number: 50, HasNumber: true},
			{DeviceID: m2, Key: powerTotalKey, Minute: from, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "W", Quality: "GOOD", Number: 50000, HasNumber: true},
		}, from, to, runStateSeriesKeys(twin))
		if chillerSteadyRunningMask(twin, idx, twin.Units[0])[0] {
			t.Fatalf("50 W standby must not be treated as running")
		}
		if !chillerSteadyRunningMask(twin, idx, twin.Units[1])[0] {
			t.Fatalf("50000 W (50 kW) must be treated as running")
		}
	})

	t.Run("upper amplitude guard applies when only peer has rated power", func(t *testing.T) {
		ch1 := "01a14000-3000-7000-8000-000000000041"
		ch2 := "01a14000-3000-7000-8000-000000000042"
		m1 := "01a14000-4000-7000-8000-000000000043"
		m2 := "01a14000-4000-7000-8000-000000000044"
		twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
			Scope: planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
			Units: []planttwin.PlantUnit{
				{AssetID: ch1, AssetCode: "ch-a", AssetName: "A 机组", AssetType: planttwin.AssetTypeChiller},
				{AssetID: ch2, AssetCode: "ch-b", AssetName: "B 机组", AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(50)},
			},
			Devices: []planttwin.TwinDevice{
				{DeviceID: m1, DeviceCode: "m1", DeviceType: "HVAC_POWER_METER"},
				{DeviceID: m2, DeviceCode: "m2", DeviceType: "HVAC_POWER_METER"},
			},
			PointBindings: []planttwin.PointBinding{
				{PointID: "r1", DeviceID: m1, DeviceCode: "m1", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "p1", DeviceID: m1, DeviceCode: "m1", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch1, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
				{PointID: "r2", DeviceID: m2, DeviceCode: "m2", PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
				{PointID: "p2", DeviceID: m2, DeviceCode: "m2", PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: ch2, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		var samples []Sample
		for m := 0; m < 1440; m++ {
			ts := from.Add(time.Duration(m) * time.Minute)
			r1, r2 := "STOPPED", "STOPPED"
			p2 := 0.0
			if m >= 120 && m < 720 {
				r1, p2 = "RUNNING", 200.0
			}
			if m >= 600 && m < 1200 {
				r2 = "RUNNING"
			}
			samples = append(samples,
				Sample{DeviceID: m1, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: r1},
				Sample{DeviceID: m1, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: 0, HasNumber: true},
				Sample{DeviceID: m2, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: r2},
				Sample{DeviceID: m2, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: p2, HasNumber: true},
			)
		}
		chk := checkByCode(t, EvaluateCommissioningInspection(twin, samples, from, to), CommissioningCheckMeterSlaveMismatch)
		if chk.Status != CommissioningStatusPass || len(chk.Findings) != 0 {
			t.Fatalf("expected PASS when netKW exceeds 2.5*peerRatedKW, got %+v", chk)
		}
	})
}

func BenchmarkEvaluateCommissioningInspection20x1440(b *testing.B) {
	from := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	to := from.Add(24 * time.Hour)
	units := make([]planttwin.PlantUnit, 0, 20)
	devices := make([]planttwin.TwinDevice, 0, 20)
	bindings := make([]planttwin.PointBinding, 0, 62)
	samples := make([]Sample, 0, 20*1440*3)
	for i := 0; i < 20; i++ {
		aid := fmt.Sprintf("01a14000-3000-7000-8000-%012d", i+1)
		did := fmt.Sprintf("01a14000-4000-7000-8000-%012d", i+1)
		code := fmt.Sprintf("ch-%02d", i+1)
		units = append(units, planttwin.PlantUnit{AssetID: aid, AssetCode: code, AssetName: code, AssetType: planttwin.AssetTypeChiller, RatedPowerKW: ptrFloat(120)})
		devices = append(devices, planttwin.TwinDevice{DeviceID: did, DeviceCode: "meter-" + code, DeviceType: "HVAC_POWER_METER"})
		bindings = append(bindings,
			planttwin.PointBinding{PointID: fmt.Sprintf("r-%d", i), DeviceID: did, DeviceCode: "meter-" + code, PointCode: runStateKey, PointType: "TELEMETRY", SubjectType: planttwin.SubjectTypeAsset, AssetID: aid, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleRunState},
			planttwin.PointBinding{PointID: fmt.Sprintf("p-%d", i), DeviceID: did, DeviceCode: "meter-" + code, PointCode: powerTotalKey, PointType: "TELEMETRY", Unit: "kW", SubjectType: planttwin.SubjectTypeAsset, AssetID: aid, BindingRole: planttwin.BindingDescribes, SemanticRole: planttwin.RoleActivePower},
			planttwin.PointBinding{PointID: fmt.Sprintf("e-%d", i), DeviceID: did, DeviceCode: "meter-" + code, PointCode: "energy_total", PointType: "COUNTER", Unit: "kWh", SubjectType: planttwin.SubjectTypeAsset, AssetID: aid, BindingRole: planttwin.BindingDescribes},
		)
		start, end := (i*40)%900, (i*40)%900+480
		energy := 0.0
		for m := 0; m < 1440; m++ {
			ts := from.Add(time.Duration(m) * time.Minute)
			on := m >= start && m < end
			pw := 0.0
			state := "STOPPED"
			if on {
				pw = 85.0
				state = "RUNNING"
			}
			energy += pw / 60.0
			samples = append(samples,
				Sample{DeviceID: did, Key: runStateKey, Minute: ts, PointType: "TELEMETRY", ValueType: "STRING", Quality: "GOOD", Text: state},
				Sample{DeviceID: did, Key: powerTotalKey, Minute: ts, PointType: "TELEMETRY", ValueType: "NUMBER", Unit: "kW", Quality: "GOOD", Number: pw, HasNumber: true},
				Sample{DeviceID: did, Key: "energy_total", Minute: ts, PointType: "COUNTER", ValueType: "NUMBER", Unit: "kWh", Quality: "GOOD", Number: energy, HasNumber: true},
			)
		}
	}
	twin, err := planttwin.NewSiteTwin(planttwin.SiteTwin{
		Scope:         planttwin.SiteScope{TenantID: songyaxuanTenant, SiteID: songyaxuanSite},
		Units:         units,
		Devices:       devices,
		PointBindings: bindings,
	})
	if err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ins := EvaluateCommissioningInspection(twin, samples, from, to)
		if ins.OverallStatus != CommissioningStatusPass {
			b.Fatalf("unexpected status %s", ins.OverallStatus)
		}
	}
}
