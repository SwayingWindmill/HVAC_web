package optimization

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

// ErrDemandEvaluationNotFound reports that no persisted demand-shaving evaluation exists for the Site.
var ErrDemandEvaluationNotFound = errors.New("optimization demand evaluation not found")

// DemandPolicyContext bundles the Site's demand policy, active tariff schedule, and latest load forecast job.
type DemandPolicyContext struct {
	Policy                 tariffmodel.SiteDemandPolicy
	Timezone               string
	TariffPeriods          []tariffmodel.Period
	HolidayDates           map[string]string
	LoadForecastSnapshotID string
	LoadForecastJobID      string
}

// DemandShavingStore persists and loads demand-shaving evaluations and policy/tariff inputs.
type DemandShavingStore interface {
	SaveDemandEvaluation(ctx context.Context, eval DemandShavingEvaluation) (DemandShavingEvaluation, error)
	LatestDemandEvaluation(ctx context.Context, tenantID, siteID string) (DemandShavingEvaluation, error)
	LoadDemandPolicyContext(ctx context.Context, tenantID, siteID string, at time.Time) (DemandPolicyContext, error)
}

// DemandTelemetryReader reads ClickHouse power history, live bucket averages, zone temperatures, and forecast series.
type DemandTelemetryReader interface {
	ReadMonthMeteredPeakKW(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, monthStart, now time.Time) (float64, error)
	ReadCurrentDemandBucket(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, bucketStart, now time.Time) (*DemandBucketEvidence, error)
	ReadForecastLoadPoints(ctx context.Context, tenantID, siteID, forecastJobID string, from, to time.Time) ([]DemandForecastPoint, error)
	ReadLatestZoneTemps(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, from, to time.Time) ([]DemandZoneTempSample, error)
}

func (store *PostgresStore) beginDemandTx(ctx context.Context, tenantID, siteID string, readOnly bool) (pgx.Tx, error) {
	if store == nil || store.pool == nil {
		return nil, errors.New("optimization postgres store is unavailable")
	}
	if !uuidPattern.MatchString(tenantID) || !uuidPattern.MatchString(siteID) {
		return nil, errors.New("demand evaluation scope is invalid")
	}
	tx, err := store.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: map[bool]pgx.TxAccessMode{true: pgx.ReadOnly, false: pgx.ReadWrite}[readOnly]})
	if err != nil {
		return nil, err
	}
	if err = optimizationScope(ctx, tx, tenantID, siteID); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}

// SaveDemandEvaluation inserts a demand-shaving evaluation row under optimization_runtime RLS.
func (store *PostgresStore) SaveDemandEvaluation(ctx context.Context, eval DemandShavingEvaluation) (DemandShavingEvaluation, error) {
	eval.EvaluatedAt = eval.EvaluatedAt.UTC()
	if eval.EvaluatedAt.IsZero() {
		eval.EvaluatedAt = time.Now().UTC()
	}
	if eval.ID == "" {
		id, err := optimizationUUIDv7(eval.EvaluatedAt)
		if err != nil {
			return DemandShavingEvaluation{}, err
		}
		eval.ID = id
	}
	payload, err := json.Marshal(eval)
	if err != nil {
		return DemandShavingEvaluation{}, fmt.Errorf("encode demand evaluation: %w", err)
	}
	tx, err := store.beginDemandTx(ctx, eval.TenantID, eval.SiteID, false)
	if err != nil {
		return DemandShavingEvaluation{}, err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `INSERT INTO core_registry.optimization_demand_evaluations (id,tenant_id,site_id,evaluated_at,status,billing_mode,effective_ceiling_kw,warning_threshold_kw,month_metered_peak_kw,current_bucket_start,elapsed_minutes,elapsed_avg_kw,live_power_kw,projected_demand_kw,required_reduction_kw,marginal_demand_rate_per_kw,payload)
VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb)`,
		eval.ID, eval.TenantID, eval.SiteID, eval.EvaluatedAt, eval.Status, eval.BillingMode,
		eval.EffectiveCeilingKW, eval.WarningThresholdKW, eval.MonthMeteredPeakKW,
		eval.CurrentBucketStart, eval.ElapsedMinutes, eval.ElapsedAvgKW, eval.LivePowerKW,
		eval.ProjectedDemandKW, eval.RequiredReductionKW, eval.MarginalDemandRatePerKW, payload)
	if err != nil {
		return DemandShavingEvaluation{}, fmt.Errorf("insert optimization demand evaluation: %w", err)
	}
	return eval, tx.Commit(ctx)
}

// LatestDemandEvaluation reads the most recent demand-shaving evaluation for a Site.
func (store *PostgresStore) LatestDemandEvaluation(ctx context.Context, tenantID, siteID string) (DemandShavingEvaluation, error) {
	tx, err := store.beginDemandTx(ctx, tenantID, siteID, true)
	if err != nil {
		return DemandShavingEvaluation{}, err
	}
	defer tx.Rollback(ctx)
	var id string
	var payload []byte
	err = tx.QueryRow(ctx, `SELECT id::text,payload FROM core_registry.optimization_demand_evaluations WHERE tenant_id=$1::uuid AND site_id=$2::uuid ORDER BY evaluated_at DESC,id DESC LIMIT 1`, tenantID, siteID).Scan(&id, &payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return DemandShavingEvaluation{}, ErrDemandEvaluationNotFound
	}
	if err != nil {
		return DemandShavingEvaluation{}, err
	}
	var eval DemandShavingEvaluation
	if err = json.Unmarshal(payload, &eval); err != nil {
		return DemandShavingEvaluation{}, fmt.Errorf("decode optimization demand evaluation: %w", err)
	}
	eval.ID = id
	return eval, tx.Commit(ctx)
}

// LoadDemandPolicyContext reads the Site's demand policy, active tariff periods, holiday overrides,
// and latest persisted SITE_LOAD forecast snapshot under optimization_runtime RLS.
func (store *PostgresStore) LoadDemandPolicyContext(ctx context.Context, tenantID, siteID string, at time.Time) (DemandPolicyContext, error) {
	evalAt := at.UTC()
	if evalAt.IsZero() {
		evalAt = time.Now().UTC()
	}
	tx, err := store.beginDemandTx(ctx, tenantID, siteID, true)
	if err != nil {
		return DemandPolicyContext{}, err
	}
	defer tx.Rollback(ctx)
	out := DemandPolicyContext{Policy: tariffmodel.SiteDemandPolicy{BillingMode: tariffmodel.DemandBillingNone, WarningShare: 0.90, StaggerStartIntervalMinutes: defaultDemandStaggerIntervalMinutes}}
	if err = tx.QueryRow(ctx, `SELECT timezone FROM core_registry.sites WHERE tenant_id=$1::uuid AND id=$2::uuid`, tenantID, siteID).Scan(&out.Timezone); errors.Is(err, pgx.ErrNoRows) {
		return DemandPolicyContext{}, ErrDemandEvaluationNotFound
	} else if err != nil {
		return DemandPolicyContext{}, err
	}
	var mode string
	var contractKW *float64
	if err = tx.QueryRow(ctx, `SELECT enabled,billing_mode,monthly_demand_rate_per_kw::float8,contract_demand_kw::float8,target_demand_kw::float8,warning_share::float8,stagger_start_interval_minutes FROM core_registry.site_demand_policies WHERE tenant_id=$1::uuid AND site_id=$2::uuid`, tenantID, siteID).Scan(&out.Policy.Enabled, &mode, &out.Policy.MonthlyDemandRatePerKW, &contractKW, &out.Policy.TargetDemandKW, &out.Policy.WarningShare, &out.Policy.StaggerStartIntervalMinutes); err == nil {
		out.Policy.BillingMode, out.Policy.ContractDemandKW = tariffmodel.DemandBillingMode(mode), contractKW
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return DemandPolicyContext{}, fmt.Errorf("query site demand policy: %w", err)
	}
	if err = loadDemandTariffContext(ctx, tx, tenantID, siteID, evalAt, &out); err != nil {
		return DemandPolicyContext{}, err
	}
	if err = tx.QueryRow(ctx, `SELECT snapshot.id::text,snapshot.forecast_job_id::text FROM core_registry.forecast_snapshots snapshot JOIN core_registry.forecast_jobs job ON job.tenant_id=snapshot.tenant_id AND job.site_id=snapshot.site_id AND job.id=snapshot.forecast_job_id WHERE snapshot.tenant_id=$1::uuid AND snapshot.site_id=$2::uuid AND job.status='PERSISTED' AND job.target='SITE_LOAD' AND snapshot.forecast_origin<=$3 AND snapshot.window_end>$3 ORDER BY snapshot.forecast_origin DESC,snapshot.created_at DESC,snapshot.id DESC LIMIT 1`, tenantID, siteID, evalAt).Scan(&out.LoadForecastSnapshotID, &out.LoadForecastJobID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return DemandPolicyContext{}, fmt.Errorf("query site load forecast snapshot: %w", err)
	}
	return out, tx.Commit(ctx)
}

func loadDemandTariffContext(ctx context.Context, tx pgx.Tx, tenantID, siteID string, evalAt time.Time, out *DemandPolicyContext) error {
	var versionID, tariffTZ string
	err := tx.QueryRow(ctx, `SELECT tv.id::text,tv.timezone FROM core_registry.tariff_assignments ta JOIN core_registry.settlement_boundaries b ON b.tenant_id=ta.tenant_id AND b.site_id=ta.site_id AND b.id=ta.boundary_id JOIN core_registry.tariff_versions tv ON tv.tenant_id=ta.tenant_id AND tv.site_id=ta.site_id AND tv.tariff_id=ta.tariff_id WHERE ta.tenant_id=$1::uuid AND ta.site_id=$2::uuid AND ta.status='RELEASED' AND ta.effective_from<=$3 AND (ta.effective_to IS NULL OR ta.effective_to>$3) AND b.status IN ('RELEASED','ACTIVE') AND b.direction='IMPORT' AND b.boundary_type IN ('GRID_CONNECTION','SITE') AND tv.status='RELEASED' AND tv.effective_from<=$3 AND (tv.effective_to IS NULL OR tv.effective_to>$3) ORDER BY CASE b.boundary_type WHEN 'GRID_CONNECTION' THEN 0 ELSE 1 END,ta.effective_from DESC,tv.version DESC LIMIT 1`, tenantID, siteID, evalAt).Scan(&versionID, &tariffTZ)
	if err == nil {
		if strings.TrimSpace(tariffTZ) != "" {
			out.Timezone = tariffTZ
		}
		rows, qErr := tx.Query(ctx, `SELECT period_code,day_type,local_start_minute,local_end_minute,COALESCE((pricing_rule->>'energyRatePerKWh')::float8,0),COALESCE((pricing_rule->>'demandRatePerKW')::float8,0) FROM core_registry.tariff_periods WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND tariff_version_id=$3::uuid ORDER BY day_type,local_start_minute`, tenantID, siteID, versionID)
		if qErr != nil {
			return fmt.Errorf("query tariff periods: %w", qErr)
		}
		defer rows.Close()
		for rows.Next() {
			var p tariffmodel.Period
			if scanErr := rows.Scan(&p.Code, &p.DayType, &p.StartMinute, &p.EndMinute, &p.EnergyRatePerKWh, &p.DemandRatePerKW); scanErr != nil {
				return scanErr
			}
			out.TariffPeriods = append(out.TariffPeriods, p)
		}
		if err = rows.Err(); err != nil {
			return err
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("query active tariff version: %w", err)
	}
	hRows, err := tx.Query(ctx, `SELECT to_char(holiday_date,'YYYY-MM-DD'),day_type FROM core_registry.site_calendar_holidays WHERE tenant_id=$1::uuid AND site_id=$2::uuid ORDER BY holiday_date`, tenantID, siteID)
	if err != nil {
		return fmt.Errorf("query site calendar holidays: %w", err)
	}
	defer hRows.Close()
	holidays := map[string]string{}
	for hRows.Next() {
		var d, dt string
		if scanErr := hRows.Scan(&d, &dt); scanErr != nil {
			return scanErr
		}
		if d != "" && dt != "" {
			holidays[d] = dt
		}
	}
	if len(holidays) > 0 {
		out.HolidayDates = holidays
	}
	return hRows.Err()
}

func (reader *ClickHouseInputReader) demandQuery(ctx context.Context, sql string) ([]byte, error) {
	if reader == nil || reader.baseURL == nil || reader.client == nil {
		return nil, errors.New("optimization demand ClickHouse reader is unavailable")
	}
	return reader.query(ctx, sql)
}

// ReadMonthMeteredPeakKW computes the highest 15-minute average active power (kW) across completed buckets in [monthStart, now.Truncate(15*time.Minute)).
func (reader *ClickHouseInputReader) ReadMonthMeteredPeakKW(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, monthStart, now time.Time) (float64, error) {
	monthStart = monthStart.UTC()
	monthEnd := now.UTC().Truncate(15 * time.Minute)
	if !monthEnd.After(monthStart) {
		return 0, nil
	}
	payload, err := reader.demandQuery(ctx, fmt.Sprintf(`SELECT max(bucket_kw) AS peakKW FROM (SELECT bucket,sum(point_kw) AS bucket_kw FROM (SELECT toStartOfFifteenMinutes(sampled_at) AS bucket,device_id,telemetry_key,avg(value_number) AS point_kw FROM telemetry_history.observations WHERE tenant_id=toUUID('%s') AND site_id=toUUID('%s') AND %s AND sampled_at>=parseDateTime64BestEffort('%s',3,'UTC') AND sampled_at<parseDateTime64BestEffort('%s',3,'UTC') AND acceptance_status IN ('ACCEPTED','OUT_OF_ORDER') AND quality='GOOD' AND value_number IS NOT NULL AND isFinite(value_number) AND value_number>=0 GROUP BY bucket,device_id,telemetry_key) GROUP BY bucket) FORMAT JSONEachRow`, clickHouseString(tenantID), clickHouseString(siteID), buildDemandPowerFilterSQL(twin), formatOptimizationTime(monthStart), formatOptimizationTime(monthEnd)))
	if err != nil {
		return 0, fmt.Errorf("query month metered peak kW: %w", err)
	}
	var row struct {
		PeakKW *float64 `json:"peakKW"`
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		return 0, nil
	}
	if err = json.NewDecoder(bytes.NewReader(payload)).Decode(&row); err != nil {
		return 0, err
	}
	if row.PeakKW == nil || !finite(*row.PeakKW) || *row.PeakKW < 0 {
		return 0, nil
	}
	return *row.PeakKW, nil
}

// ReadCurrentDemandBucket reads 1-minute active power samples for the in-progress 15-minute bucket.
func (reader *ClickHouseInputReader) ReadCurrentDemandBucket(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, bucketStart, now time.Time) (*DemandBucketEvidence, error) {
	payload, err := reader.demandQuery(ctx, fmt.Sprintf(`SELECT formatDateTime(minute_ts,'%%Y-%%m-%%dT%%H:%%i:%%SZ','UTC') AS minuteTs,sum(point_kw) AS kw FROM (SELECT toStartOfMinute(sampled_at) AS minute_ts,device_id,telemetry_key,avg(value_number) AS point_kw FROM telemetry_history.observations WHERE tenant_id=toUUID('%s') AND site_id=toUUID('%s') AND %s AND sampled_at>=parseDateTime64BestEffort('%s',3,'UTC') AND sampled_at<=parseDateTime64BestEffort('%s',3,'UTC') AND acceptance_status IN ('ACCEPTED','OUT_OF_ORDER') AND quality='GOOD' AND value_number IS NOT NULL AND isFinite(value_number) AND value_number>=0 GROUP BY minute_ts,device_id,telemetry_key) GROUP BY minute_ts ORDER BY minute_ts ASC FORMAT JSONEachRow`, clickHouseString(tenantID), clickHouseString(siteID), buildDemandPowerFilterSQL(twin), formatOptimizationTime(bucketStart), formatOptimizationTime(now)))
	if err != nil {
		return nil, fmt.Errorf("query current demand bucket: %w", err)
	}
	var r struct {
		MinuteTS string  `json:"minuteTs"`
		KW       float64 `json:"kw"`
	}
	dec, sumKW, lastKW, count := json.NewDecoder(bytes.NewReader(payload)), 0.0, 0.0, 0
	for {
		if err = dec.Decode(&r); errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if finite(r.KW) && r.KW >= 0 {
			sumKW, lastKW, count = sumKW+r.KW, r.KW, count+1
		}
	}
	if count == 0 {
		return nil, nil
	}
	return &DemandBucketEvidence{BucketStart: bucketStart.UTC(), ElapsedMinutes: math.Max(0, math.Min(defaultDemandBucketMinutes, now.UTC().Sub(bucketStart.UTC()).Minutes())), ElapsedAvgKW: sumKW / float64(count), LivePowerKW: lastKW, SampleCount: count}, nil
}

// ReadForecastLoadPoints reads 15-minute SITE_LOAD forecast series points in (from, to].
func (reader *ClickHouseInputReader) ReadForecastLoadPoints(ctx context.Context, tenantID, siteID, forecastJobID string, from, to time.Time) ([]DemandForecastPoint, error) {
	forecastJobID = strings.TrimSpace(forecastJobID)
	if forecastJobID == "" {
		return nil, nil
	}
	if !uuidPattern.MatchString(tenantID) || !uuidPattern.MatchString(siteID) || !uuidPattern.MatchString(forecastJobID) {
		return nil, errors.New("forecast load series scope is invalid")
	}
	payload, err := reader.demandQuery(ctx, fmt.Sprintf(`SELECT formatDateTime(forecast_for,'%%Y-%%m-%%dT%%H:%%i:%%SZ','UTC') AS forecastFor,value AS loadKw,quality FROM analytics.forecast_series_v1 WHERE tenant_id=toUUID('%s') AND site_id=toUUID('%s') AND target='SITE_LOAD' AND forecast_job_id=toUUID('%s') AND forecast_for>parseDateTime64BestEffort('%s',3,'UTC') AND forecast_for<=parseDateTime64BestEffort('%s',3,'UTC') ORDER BY forecast_for ASC FORMAT JSONEachRow`, clickHouseString(tenantID), clickHouseString(siteID), clickHouseString(forecastJobID), formatOptimizationTime(from), formatOptimizationTime(to)))
	if err != nil {
		return nil, fmt.Errorf("query forecast load series: %w", err)
	}
	var r struct {
		ForecastFor string  `json:"forecastFor"`
		LoadKW      float64 `json:"loadKw"`
		Quality     string  `json:"quality"`
	}
	dec, points := json.NewDecoder(bytes.NewReader(payload)), make([]DemandForecastPoint, 0, 96)
	for {
		if err = dec.Decode(&r); errors.Is(err, io.EOF) {
			return points, nil
		}
		if err != nil {
			return nil, err
		}
		if ts, parseErr := time.Parse(time.RFC3339, r.ForecastFor); parseErr == nil {
			points = append(points, DemandForecastPoint{ts.UTC(), r.LoadKW, r.Quality})
		}
	}
}

// ReadLatestZoneTemps reads the latest GOOD finite ZONE_TEMP observations in [from, to].
func (reader *ClickHouseInputReader) ReadLatestZoneTemps(ctx context.Context, tenantID, siteID string, twin *planttwin.SiteTwin, from, to time.Time) ([]DemandZoneTempSample, error) {
	if twin == nil || to.Before(from) {
		return nil, nil
	}
	bindings := twin.PointsByRole(planttwin.RoleZoneTemp)
	filterSQL := buildDeviceTelemetryFilterSQL(bindings)
	if len(bindings) == 0 || filterSQL == "" {
		return nil, nil
	}
	if !uuidPattern.MatchString(tenantID) || !uuidPattern.MatchString(siteID) {
		return nil, errors.New("zone temperature telemetry scope is invalid")
	}
	pointIndex := indexZoneTempPointIDs(bindings)
	payload, err := reader.demandQuery(ctx, fmt.Sprintf(`SELECT toString(device_id) AS deviceId,source_id AS sourceId,telemetry_key AS telemetryKey,value_number AS valueNumber,quality,formatDateTime(sampled_at,'%%Y-%%m-%%dT%%H:%%i:%%S.%%fZ','UTC') AS sampledAt FROM (SELECT device_id,source_id,telemetry_key,value_number,quality,sampled_at,row_number() OVER (PARTITION BY device_id,telemetry_key ORDER BY sampled_at DESC,received_at DESC,history_sequence DESC,observation_id DESC) AS row_num FROM telemetry_history.observations WHERE tenant_id=toUUID('%s') AND site_id=toUUID('%s') AND %s AND sampled_at>=parseDateTime64BestEffort('%s',3,'UTC') AND sampled_at<=parseDateTime64BestEffort('%s',3,'UTC') AND acceptance_status IN ('ACCEPTED','OUT_OF_ORDER') AND quality='GOOD' AND value_number IS NOT NULL AND isFinite(value_number) AND device_id IS NOT NULL) WHERE row_num=1 FORMAT JSONEachRow`, clickHouseString(tenantID), clickHouseString(siteID), filterSQL, formatOptimizationTime(from), formatOptimizationTime(to)))
	if err != nil {
		return nil, fmt.Errorf("query latest zone temperatures: %w", err)
	}
	var r struct {
		DeviceID     string  `json:"deviceId"`
		SourceID     string  `json:"sourceId"`
		TelemetryKey string  `json:"telemetryKey"`
		ValueNumber  float64 `json:"valueNumber"`
		Quality      string  `json:"quality"`
		SampledAt    string  `json:"sampledAt"`
	}
	dec, samples := json.NewDecoder(bytes.NewReader(payload)), make([]DemandZoneTempSample, 0, len(bindings))
	for {
		if err = dec.Decode(&r); errors.Is(err, io.EOF) {
			return samples, nil
		}
		if err != nil {
			return nil, err
		}
		sampledAt, parseErr := time.Parse(time.RFC3339Nano, r.SampledAt)
		if parseErr != nil {
			return nil, parseErr
		}
		if !finite(r.ValueNumber) {
			continue
		}
		pointID := lookupZoneTempPointID(pointIndex, r.DeviceID, r.SourceID, r.TelemetryKey)
		samples = append(samples, DemandZoneTempSample{PointID: pointID, ValueC: r.ValueNumber, Quality: r.Quality, SampledAt: sampledAt.UTC()})
	}
}

func indexZoneTempPointIDs(bindings []planttwin.PointBinding) map[string]string {
	idx := make(map[string]string, len(bindings)*2)
	for _, pb := range bindings {
		pid := strings.TrimSpace(pb.PointID)
		if pid == "" {
			continue
		}
		for _, key := range collectPointKeys(pb) {
			if devID := strings.ToLower(strings.TrimSpace(pb.DeviceID)); devID != "" {
				if _, ok := idx[devID+"|"+key]; !ok {
					idx[devID+"|"+key] = pid
				}
			}
			for _, src := range []string{pb.DeviceSourceKey, pb.DeviceCode} {
				if s := strings.ToLower(strings.TrimSpace(src)); s != "" {
					if _, ok := idx["src:"+s+"|"+key]; !ok {
						idx["src:"+s+"|"+key] = pid
					}
				}
			}
		}
	}
	return idx
}

func lookupZoneTempPointID(idx map[string]string, deviceID, sourceID, telemetryKey string) string {
	key := strings.TrimSpace(telemetryKey)
	if devID := strings.ToLower(strings.TrimSpace(deviceID)); devID != "" {
		if pid, ok := idx[devID+"|"+key]; ok {
			return pid
		}
	}
	if src := strings.ToLower(strings.TrimSpace(sourceID)); src != "" {
		if pid, ok := idx["src:"+src+"|"+key]; ok {
			return pid
		}
	}
	if strings.TrimSpace(deviceID) != "" && key != "" {
		return strings.TrimSpace(deviceID) + ":" + key
	}
	return key
}

func buildDemandPowerFilterSQL(twin *planttwin.SiteTwin) string {
	if twin != nil {
		var sitePower []planttwin.PointBinding
		allPower := twin.PointsByRole(planttwin.RoleActivePower)
		for _, pb := range allPower {
			if s := strings.ToUpper(strings.TrimSpace(pb.SubjectType)); s == planttwin.SubjectTypeSite || (s == "" && strings.TrimSpace(pb.AssetID) == "") {
				sitePower = append(sitePower, pb)
			}
		}
		if sql := buildDeviceTelemetryFilterSQL(sitePower); sql != "" {
			return sql
		}
		if sql := buildDeviceTelemetryFilterSQL(allPower); sql != "" {
			return sql
		}
	}
	return "telemetry_key IN ('active_power','total_active_power')"
}

func (service *Service) effectiveDemandStore() DemandShavingStore {
	if service != nil {
		if s, ok := service.publication.(DemandShavingStore); ok {
			return s
		}
	}
	return nil
}
func (service *Service) effectiveDemandTelemetry() DemandTelemetryReader {
	if service != nil && service.staging != nil {
		if r, ok := service.staging.Snapshot.(DemandTelemetryReader); ok {
			return r
		}
	}
	if service != nil {
		if r, ok := service.shadowReader.(DemandTelemetryReader); ok {
			return r
		}
	}
	return nil
}
func (service *Service) LatestDemandShaving(ctx context.Context, tenantID, siteID string) (DemandShavingEvaluation, error) {
	if store := service.effectiveDemandStore(); store != nil {
		return store.LatestDemandEvaluation(ctx, tenantID, siteID)
	}
	return DemandShavingEvaluation{}, ErrDemandEvaluationNotFound
}

// EvaluateDemandShaving gathers demand policy, tariff schedule, forecast load, live bucket,
// and plant twin telemetry, runs EvaluateDemandShaving, and persists the result.
func (service *Service) EvaluateDemandShaving(ctx context.Context, tenantID, siteID string) (DemandShavingEvaluation, error) {
	store := service.effectiveDemandStore()
	if store == nil {
		return DemandShavingEvaluation{}, ErrDemandEvaluationNotFound
	}
	now := service.clock().UTC()
	policyCtx, err := store.LoadDemandPolicyContext(ctx, tenantID, siteID, now)
	if err != nil {
		return DemandShavingEvaluation{}, err
	}
	var twin *planttwin.SiteTwin
	var loader planttwin.Loader
	if l, ok := service.publication.(planttwin.Loader); ok {
		loader = l
	} else if service.staging != nil {
		loader = service.staging.TwinLoader
	}
	if loader != nil {
		if loaded, lErr := loader.LoadSiteTwin(ctx, planttwin.SiteScope{TenantID: tenantID, SiteID: siteID}, now); lErr == nil {
			twin = &loaded
		} else if !errors.Is(lErr, planttwin.ErrSiteNotFound) {
			return DemandShavingEvaluation{}, lErr
		}
	}
	input := DemandShavingInput{TenantID: tenantID, SiteID: siteID, EvaluatedAt: now, Timezone: policyCtx.Timezone, Policy: policyCtx.Policy, TariffPeriods: policyCtx.TariffPeriods, HolidayDates: policyCtx.HolidayDates, Twin: twin}
	if twin != nil && len(twin.Schedule.Slots) > 0 {
		if se, seErr := planttwin.EvaluateOperatingSchedule(now, twin.Schedule); seErr == nil {
			input.ScheduleEval = &se
		}
	}
	if policyCtx.Policy.Enabled && policyCtx.Policy.BillingMode != tariffmodel.DemandBillingNone {
		if reader := service.effectiveDemandTelemetry(); reader != nil {
			loc := resolveDemandLocation(policyCtx.Timezone, twin)
			ln := now.In(loc)
			monthStart := time.Date(ln.Year(), ln.Month(), 1, 0, 0, 0, 0, loc).UTC()
			if peak, pErr := reader.ReadMonthMeteredPeakKW(ctx, tenantID, siteID, twin, monthStart, now); pErr == nil {
				input.MonthMeteredPeakKW = peak
			} else {
				input.DataDiagnostics = append(input.DataDiagnostics, DemandShavingDiagnostic{"MONTH_PEAK_READ_FAILED", pErr.Error()})
			}
			if bucket, bErr := reader.ReadCurrentDemandBucket(ctx, tenantID, siteID, twin, now.Truncate(15*time.Minute), now); bErr == nil {
				input.CurrentBucket = bucket
			} else {
				input.DataDiagnostics = append(input.DataDiagnostics, DemandShavingDiagnostic{"CURRENT_BUCKET_READ_FAILED", bErr.Error()})
			}
			if policyCtx.LoadForecastJobID != "" {
				if pts, fErr := reader.ReadForecastLoadPoints(ctx, tenantID, siteID, policyCtx.LoadForecastJobID, now, now.Add(defaultDemandForecastHorizon)); fErr == nil {
					input.ForecastPoints = pts
				} else {
					input.DataDiagnostics = append(input.DataDiagnostics, DemandShavingDiagnostic{"FORECAST_LOAD_READ_FAILED", fErr.Error()})
				}
			}
			if zoneTemps, zErr := reader.ReadLatestZoneTemps(ctx, tenantID, siteID, twin, now.Add(-30*time.Minute), now); zErr == nil {
				input.ZoneTemps = zoneTemps
			} else {
				input.DataDiagnostics = append(input.DataDiagnostics, DemandShavingDiagnostic{"ZONE_TEMP_READ_FAILED", zErr.Error()})
			}
		}
		if service.staging != nil && service.staging.Snapshot != nil {
			hydrateDemandFromStagingSnapshot(ctx, service.staging.Snapshot, tenantID, siteID, now, twin, &input)
		}
	}
	return store.SaveDemandEvaluation(ctx, EvaluateDemandShaving(input))
}

func hydrateDemandFromStagingSnapshot(ctx context.Context, reader StagingSnapshotReader, tenantID, siteID string, now time.Time, twin *planttwin.SiteTwin, input *DemandShavingInput) {
	var topo *StagingTopology
	if twin != nil {
		built := stagingTopologyFromTwin(*twin)
		topo = &built
	}
	snap, err := reader.ReadStagingSnapshot(ctx, StagingSnapshotQuery{TenantID: tenantID, SiteID: siteID, At: now, Policy: DefaultStagingPolicy(), Topology: topo, Twin: twin})
	if err != nil {
		input.DataDiagnostics = append(input.DataDiagnostics, DemandShavingDiagnostic{"STAGING_SNAPSHOT_READ_FAILED", err.Error()})
		return
	}
	if mode := strings.TrimSpace(snap.SiteControlMode); mode != "" {
		input.SiteControlMode = mode
	}
	if snap.HeaderSupplyC != nil {
		input.CurrentSupplyTempC = float64Ptr(snap.HeaderSupplyC.Value)
	}
	for _, ch := range snap.Chillers {
		runState, _ := resolveChillerRunState(ch, now, DefaultStagingPolicy())
		pwr := 0.0
		if ch.Power != nil && finite(ch.Power.Value) && ch.Power.Value > 0 {
			pwr = ch.Power.Value
		}
		lk, _ := lookupAssetControlLock(snap.AssetControlLocks, ch.AssetID, ch.AssetCode)
		input.Chillers = append(input.Chillers, DemandChillerState{AssetID: ch.AssetID, AssetCode: ch.AssetCode, AssetName: ch.AssetName, RunState: runState, PowerKW: pwr, FeederAuxiliaryPowerKW: ch.FeederAuxiliaryPowerKW, RunningSince: ch.RunningSince, LockMode: lk.LockMode, LockReason: lk.Reason, CommandPointIDs: extractAssetCommandPointIDs(snap.CommandPointIDs, ch.AssetID, ch.AssetCode)})
	}
}

func extractAssetCommandPointIDs(all map[string]string, assetID, assetCode string) map[string]string {
	if len(all) == 0 {
		return nil
	}
	var out map[string]string
	for _, ref := range []string{assetID, assetCode} {
		target := strings.ToLower(strings.TrimSpace(ref))
		if target == "" {
			continue
		}
		for k, pid := range all {
			assetPart, capPart, ok := strings.Cut(k, "|")
			if !ok || strings.ToLower(strings.TrimSpace(assetPart)) != target {
				continue
			}
			capName := strings.ToUpper(strings.TrimSpace(capPart))
			cleanPID := strings.TrimSpace(pid)
			if capName == "" || cleanPID == "" {
				continue
			}
			if out == nil {
				out = map[string]string{}
			}
			if _, exists := out[capName]; !exists {
				out[capName] = cleanPID
			}
		}
	}
	return out
}
