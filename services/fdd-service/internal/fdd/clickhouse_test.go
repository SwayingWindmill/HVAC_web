package fdd

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// FDD reads a window as each device's last observation of each key per minute, scoped by Tenant,
// Site and the devices the loop and its gates name; replay fixtures are such responses.
func TestClickHouseEvidenceReadsTheWindowPerMinuteForTheLoopAndItsGates(t *testing.T) {
	rows, err := os.ReadFile("testdata/songyaxuan-low-delta-t-2026-10-16T0030Z.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	var sql string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		sql = string(body)
		if user, _, ok := request.BasicAuth(); !ok || user != "fdd_service_reader" {
			t.Errorf("reader account=%q", user)
		}
		_, _ = writer.Write(rows)
	}))
	defer server.Close()
	evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	to := time.Date(2026, 10, 16, 0, 30, 0, 0, time.UTC)
	query := WindowQuery{TenantID: songyaxuanTenant, SiteID: songyaxuanSite, LoopDeviceID: songyaxuanLoop, GateDeviceIDs: songyaxuanTopology().DeviceIDs(), From: to.Add(-25 * time.Minute), To: to}
	samples, err := evidence.WindowSamples(t.Context(), query)
	if err != nil {
		t.Fatal(err)
	}
	if len(samples) != 115 || samples[0].Minute.Before(query.From) || !samples[len(samples)-1].Minute.Before(to) {
		t.Fatalf("samples=%d first=%v last=%v", len(samples), samples[0].Minute, samples[len(samples)-1].Minute)
	}
	var runState Sample
	for _, sample := range samples {
		if sample.Key == runStateKey && sample.DeviceID == "01a14000-4000-7000-8000-000000000005" {
			runState = sample
		}
	}
	if runState.Text != "RUNNING" || runState.HasNumber || runState.ValueType != "STRING" {
		t.Fatalf("a run state keeps its text and has no number: %#v", runState)
	}
	for _, scope := range []string{
		"tenant_id=toUUID('" + songyaxuanTenant + "')", "site_id=toUUID('" + songyaxuanSite + "')",
		"device_id=toUUID('" + songyaxuanLoop + "')", "toUUID('01a14000-4000-7000-8000-000000000006')",
		"sampled_at >= parseDateTime64BestEffort('2026-10-16T00:05:00Z'", "sampled_at < parseDateTime64BestEffort('2026-10-16T00:30:00Z'",
		"received_at <= parseDateTime64BestEffort('2026-10-16T00:30:00Z'",
	} {
		if !strings.Contains(sql, scope) {
			t.Fatalf("evidence query is not scoped by %s:\n%s", scope, sql)
		}
	}

	query.GateDeviceIDs = []string{"not-a-uuid"}
	if _, err = evidence.WindowSamples(t.Context(), query); err == nil {
		t.Fatal("a gate device that is not a UUID reached the query")
	}
}

func TestClickHouseEvidenceReadsExplicitSplitPointBindings(t *testing.T) {
	var sql string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		sql = string(body)
		writer.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	to := time.Date(2026, 10, 16, 0, 30, 0, 0, time.UTC)
	tempDev := "019a0000-4000-7000-8000-000000000001"
	meterDev := "019a0000-4000-7000-8000-000000000002"
	ctrlDev := "019a0000-4000-7000-8000-000000000003"
	query := WindowQuery{
		TenantID: songyaxuanTenant,
		SiteID:   songyaxuanSite,
		Points: []PointRef{
			{DeviceID: tempDev, Key: "t18"},
			{DeviceID: tempDev, Key: "t16"},
			{DeviceID: meterDev, Key: "kw_ch1"},
			{DeviceID: ctrlDev, Key: "di_run"},
		},
		From: to.Add(-25 * time.Minute),
		To:   to,
	}
	if _, err := evidence.WindowSamples(t.Context(), query); err != nil {
		t.Fatal(err)
	}
	for _, wantClause := range []string{
		"(device_id=toUUID('" + tempDev + "') AND telemetry_key IN ('t16','t18'))",
		"(device_id=toUUID('" + meterDev + "') AND telemetry_key IN ('kw_ch1'))",
		"(device_id=toUUID('" + ctrlDev + "') AND telemetry_key IN ('di_run'))",
	} {
		if !strings.Contains(sql, wantClause) {
			t.Fatalf("expected split device scope %s in SQL:\n%s", wantClause, sql)
		}
	}
	for _, forbidden := range []string{supplyTemperatureKey, returnTemperatureKey, powerTotalKey, runStateKey} {
		if strings.Contains(sql, forbidden) {
			t.Fatalf("explicit point query unexpectedly fell back to default key %q:\n%s", forbidden, sql)
		}
	}

	query.Points = []PointRef{{DeviceID: tempDev, Key: "bad'key"}}
	if _, err := evidence.WindowSamples(t.Context(), query); err == nil {
		t.Fatal("invalid telemetry key reached ClickHouse query")
	}
}

func TestClickHouseEvidenceListRecentMeterBalanceSites(t *testing.T) {
	var capturedSQL string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		capturedSQL = string(body)
		if user, _, ok := request.BasicAuth(); !ok || user != "fdd_service_reader" {
			t.Errorf("reader account=%q ok=%t", user, ok)
		}
		_, _ = writer.Write([]byte(strings.Join([]string{
			`{"tenant_id":"01990000-3000-7000-8000-000000000001","site_id":"01990000-5000-7000-8000-000000000001"}`,
			`{"tenant_id":"01990000-3000-7000-8000-000000000002","site_id":"01990000-5000-7000-8000-000000000009"}`,
		}, "\n") + "\n"))
	}))
	defer server.Close()

	evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	from := time.Date(2026, 10, 16, 0, 0, 0, 0, time.UTC)
	to := from.Add(24 * time.Hour)

	sites, err := evidence.ListRecentMeterBalanceSites(t.Context(), from, to)
	if err != nil {
		t.Fatalf("ListRecentMeterBalanceSites failed: %v", err)
	}
	want := []SiteRuleScope{
		{TenantID: "01990000-3000-7000-8000-000000000001", SiteID: "01990000-5000-7000-8000-000000000001"},
		{TenantID: "01990000-3000-7000-8000-000000000002", SiteID: "01990000-5000-7000-8000-000000000009"},
	}
	if !reflect.DeepEqual(sites, want) {
		t.Fatalf("sites=%#v want=%#v", sites, want)
	}
	for _, needle := range []string{
		"SELECT DISTINCT toString(b.tenant_id) AS tenant_id, toString(b.site_id) AS site_id",
		"FROM analytics.site_meter_balance_hourly AS b",
		"parseDateTime64BestEffort('2026-10-16T00:00:00Z',3,'UTC')",
		"parseDateTime64BestEffort('2026-10-17T00:00:00Z',3,'UTC')",
		"ORDER BY tenant_id ASC, site_id ASC",
		"LIMIT 1000",
		"FORMAT JSONEachRow",
	} {
		if !strings.Contains(capturedSQL, needle) {
			t.Fatalf("missing SQL fragment %q in:\n%s", needle, capturedSQL)
		}
	}
}

func TestClickHouseEvidenceListRecentMeterBalanceSitesValidationAndErrors(t *testing.T) {
	from := time.Date(2026, 10, 16, 0, 0, 0, 0, time.UTC)
	to := from.Add(time.Hour)

	var nilEvidence *ClickHouseEvidence
	if _, err := nilEvidence.ListRecentMeterBalanceSites(context.Background(), from, to); err == nil {
		t.Fatal("expected error on nil ClickHouseEvidence")
	}

	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte(`{"tenant_id":"not-a-uuid","site_id":"01990000-5000-7000-8000-000000000001"}` + "\n"))
	}))
	defer server.Close()

	evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := evidence.ListRecentMeterBalanceSites(t.Context(), to, from); err == nil {
		t.Fatal("expected error when to <= from")
	}
	if _, err := evidence.ListRecentMeterBalanceSites(t.Context(), from, to); err == nil {
		t.Fatal("expected error for invalid UUID in ClickHouse response")
	}
}

func TestClickHouseEvidenceWindowSamplesStreamsOver8MiB(t *testing.T) {
	// One row mirrors ClickHouse JSONEachRow output (~239 bytes); 40,000 rows exceed 8 MiB uncompressed.
	const rowCount = 40000
	const sampleLine = `{"device":"01a14000-4000-7000-8000-000000000009","key":"supply_water_temperature","minute":"2026-10-16T00:05:00Z","observation":"01a14206-c90f-71ce-ba24-f9861e2cfaf9","kind":"TELEMETRY","type":"NUMBER","unit_code":"Cel","sample_quality":"GOOD","number":6.5,"text":null}` + "\n"
	if int64(len(sampleLine)*rowCount) <= maximumEvidenceResponseBytes {
		t.Fatalf("fixture size %d must exceed %d", len(sampleLine)*rowCount, maximumEvidenceResponseBytes)
	}

	for _, tc := range []struct {
		name string
		gzip bool
	}{
		{name: "plain", gzip: false},
		{name: "gzip", gzip: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var gotCompressQuery string
			var gotAcceptEncoding string
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				gotCompressQuery = request.URL.Query().Get("enable_http_compression")
				gotAcceptEncoding = request.Header.Get("Accept-Encoding")
				var out io.Writer = writer
				var gz *gzip.Writer
				if tc.gzip {
					writer.Header().Set("Content-Encoding", "gzip")
					gz, _ = gzip.NewWriterLevel(writer, gzip.BestSpeed)
					out = gz
				}
				for i := 0; i < rowCount; i++ {
					if _, err := io.WriteString(out, sampleLine); err != nil {
						return
					}
				}
				if gz != nil {
					_ = gz.Close()
				}
			}))
			defer server.Close()

			evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
			if err != nil {
				t.Fatal(err)
			}
			to := time.Date(2026, 10, 16, 0, 30, 0, 0, time.UTC)
			query := WindowQuery{
				TenantID:      songyaxuanTenant,
				SiteID:        songyaxuanSite,
				LoopDeviceID:  songyaxuanLoop,
				GateDeviceIDs: songyaxuanTopology().DeviceIDs(),
				From:          to.Add(-24 * time.Hour),
				To:            to,
			}
			samples, err := evidence.WindowSamples(t.Context(), query)
			if err != nil {
				t.Fatalf("WindowSamples failed on >8 MiB %s stream: %v", tc.name, err)
			}
			if gotCompressQuery != "1" || gotAcceptEncoding != "gzip" {
				t.Fatalf("OpenStream compression headers missing: enable_http_compression=%q Accept-Encoding=%q", gotCompressQuery, gotAcceptEncoding)
			}
			if len(samples) != rowCount {
				t.Fatalf("decoded %d samples, want %d", len(samples), rowCount)
			}
			first, last := samples[0], samples[len(samples)-1]
			if first.DeviceID != "01a14000-4000-7000-8000-000000000009" || !first.HasNumber || first.Number != 6.5 || last.Unit != "Cel" {
				t.Fatalf("unexpected decoded boundary samples: first=%#v last=%#v", first, last)
			}
		})
	}
}

func TestClickHouseEvidenceWindowSamplesNon200Status(t *testing.T) {
	for _, status := range []int{http.StatusNoContent, http.StatusInternalServerError} {
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			writer.WriteHeader(status)
			if status != http.StatusNoContent {
				_, _ = io.WriteString(writer, "SECRET_CLICKHOUSE_DETAIL")
			}
		}))
		evidence, err := NewClickHouseEvidence(server.URL, "fdd_service_reader", "", server.Client())
		if err != nil {
			server.Close()
			t.Fatal(err)
		}
		to := time.Date(2026, 10, 16, 0, 30, 0, 0, time.UTC)
		query := WindowQuery{
			TenantID:     songyaxuanTenant,
			SiteID:       songyaxuanSite,
			LoopDeviceID: songyaxuanLoop,
			From:         to.Add(-25 * time.Minute),
			To:           to,
		}
		_, err = evidence.WindowSamples(t.Context(), query)
		server.Close()
		if err == nil {
			t.Fatalf("status %d: expected error", status)
		}
		wantErr := fmt.Sprintf("query FDD evidence: ClickHouse status %d", status)
		if err.Error() != wantErr || strings.Contains(err.Error(), "SECRET_CLICKHOUSE_DETAIL") {
			t.Fatalf("status %d: got error %q, want %q", status, err.Error(), wantErr)
		}
	}
}
