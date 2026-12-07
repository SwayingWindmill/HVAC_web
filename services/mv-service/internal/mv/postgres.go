package mv

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/quanlaihe/hvac-web/libs/analyticsmodel"
	"github.com/quanlaihe/hvac-web/libs/schedulerjob"
)

// PostgresStore keeps measures and verified days in core_registry as mv_runtime, scoped by
// Tenant and Site row security; it also reads the Site's clock.
type PostgresStore struct{ pool *pgxpool.Pool }

var _ ControlTickSource = (*PostgresStore)(nil)

// ParsePostgresPoolConfig builds a pgxpool configuration with bounded pool sizing and health checks.
func ParsePostgresPoolConfig(dsn string) (*pgxpool.Config, error) {
	if strings.TrimSpace(dsn) == "" {
		return nil, errors.New("M&V postgres dsn is required")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse M&V postgres dsn: %w", err)
	}
	config.MaxConns = 16
	config.MinConns = 1
	config.MaxConnLifetime = 30 * time.Minute
	config.MaxConnIdleTime = 5 * time.Minute
	config.HealthCheckPeriod = 30 * time.Second
	return config, nil
}

func OpenPostgres(ctx context.Context, dsn string) (*PostgresStore, error) {
	config, err := ParsePostgresPoolConfig(dsn)
	if err != nil {
		return nil, err
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err = pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, err
	}
	return &PostgresStore{pool: pool}, nil
}

func (store *PostgresStore) Close() {
	if store != nil && store.pool != nil {
		store.pool.Close()
	}
}

// Ping verifies PostgreSQL connectivity for readiness probes.
func (store *PostgresStore) Ping(ctx context.Context) error {
	if store == nil || store.pool == nil {
		return errors.New("M&V postgres store is not initialized")
	}
	return store.pool.Ping(ctx)
}

func (store *PostgresStore) EvaluationQueue() (*schedulerjob.Queue, error) {
	return schedulerjob.NewQueue(store.pool, EvaluationJobType)
}

// scoped runs work in a transaction bound to one Tenant and Site.
func (store *PostgresStore) scoped(ctx context.Context, tenantID, siteID string, readOnly bool, work func(pgx.Tx) error) error {
	if !uuidPattern.MatchString(tenantID) || !uuidPattern.MatchString(siteID) {
		return errors.New("savings scope must contain valid tenant and site UUIDs")
	}
	options := pgx.TxOptions{}
	if readOnly {
		options.AccessMode = pgx.ReadOnly
	}
	tx, err := store.pool.BeginTx(ctx, options)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT set_config('app.tenant_id',$1,true), set_config('app.authorized_site_ids',$2,true)`, tenantID, "{"+siteID+"}"); err != nil {
		return err
	}
	if err = work(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

const measureColumns = `id::text, tenant_id::text, site_id::text, name, kind, description, evidence, evidence_command_id::text, boundary_device_id::text, planned_at, implemented_at, ended_at,
investment_cny, expected_annual_kwh, status, baseline_from, baseline_to, baseline_intercept_kwh, baseline_slope, baseline_samples,
baseline_expected_hours, baseline_cv_rmse, baseline_nmbe, baseline_trusted, baseline_reason,
baseline_model_kind, baseline_wet_bulb_slope, baseline_r_squared, baseline_mean_wet_bulb_c,
created_by::text, updated_by::text, created_at, updated_at`

const dailyColumns = `measure_id::text, to_char(day, 'YYYY-MM-DD'), expected_hours, hours, unpriced_hours,
adjusted_baseline_kwh, actual_kwh, avoided_kwh, avoided_cost, plant_kwh,
mean_wet_bulb_c, mean_dry_bulb_c, mean_load_ratio, ai_closed_loop_share, verified_at`

func scanMeasure(row pgx.Row) (Measure, error) {
	var measure Measure
	var kind, status, modelKind string
	var from, to *time.Time
	var intercept, slope, cvrmse, nmbe, wetBulbSlope, rSquared, meanWetBulbC *float64
	var samples, expected *int
	var trusted *bool
	var reason string
	err := row.Scan(&measure.ID, &measure.TenantID, &measure.SiteID, &measure.Name, &kind, &measure.Description, &measure.Evidence, &measure.EvidenceCommandID,
		&measure.BoundaryDeviceID, &measure.PlannedAt, &measure.ImplementedAt, &measure.EndedAt, &measure.InvestmentCNY, &measure.ExpectedAnnualKWh, &status,
		&from, &to, &intercept, &slope, &samples, &expected, &cvrmse, &nmbe, &trusted, &reason,
		&modelKind, &wetBulbSlope, &rSquared, &meanWetBulbC,
		&measure.CreatedBy, &measure.UpdatedBy, &measure.CreatedAt, &measure.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Measure{}, ErrMeasureNotFound
	}
	if err != nil {
		return Measure{}, err
	}
	measure.Kind, measure.Status = Kind(kind), Status(status)
	if trusted != nil {
		if modelKind == "" {
			modelKind = ModelKindUnivariateCooling
		}
		measure.Baseline = &Baseline{
			From: *from, To: *to, ModelKind: modelKind, Intercept: *intercept, Slope: *slope,
			WetBulbSlope: wetBulbSlope, RSquared: rSquared, MeanWetBulbC: meanWetBulbC,
			Samples: *samples, ExpectedHours: *expected, CVRMSE: *cvrmse, NMBE: *nmbe, Trusted: *trusted, Reason: reason,
		}
	}
	return measure, nil
}

// baselineArgs flattens a measure's baseline into its nullable columns.
func baselineArgs(baseline *Baseline) []any {
	if baseline == nil {
		return []any{nil, nil, nil, nil, nil, nil, nil, nil, nil, "", ModelKindUnivariateCooling, nil, nil, nil}
	}
	modelKind := baseline.ModelKind
	if modelKind == "" {
		modelKind = ModelKindUnivariateCooling
	}
	return []any{baseline.From, baseline.To, baseline.Intercept, baseline.Slope, baseline.Samples, baseline.ExpectedHours,
		baseline.CVRMSE, baseline.NMBE, baseline.Trusted, baseline.Reason,
		modelKind, baseline.WetBulbSlope, baseline.RSquared, baseline.MeanWetBulbC}
}

func overlapError(err error) error {
	var pgError *pgconn.PgError
	if errors.As(err, &pgError) && pgError.Code == "23P01" {
		return ErrReportingOverlap
	}
	return err
}

func (store *PostgresStore) InsertMeasure(ctx context.Context, measure Measure) error {
	return store.scoped(ctx, measure.TenantID, measure.SiteID, false, func(tx pgx.Tx) error {
		if measure.EvidenceCommandID != nil {
			// Two pages adopting the same executed command at once queue here, and the second finds the first.
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('savings-measure-command:' || $1, 0))`, *measure.EvidenceCommandID); err != nil {
				return fmt.Errorf("lock the cited command: %w", err)
			}
			var cited bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM core_registry.savings_measures
WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND evidence_command_id = $3::uuid)`,
				measure.TenantID, measure.SiteID, *measure.EvidenceCommandID).Scan(&cited); err != nil {
				return fmt.Errorf("check the cited command: %w", err)
			}
			if cited {
				return ErrCommandCited
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO core_registry.savings_measures(id, tenant_id, site_id, name, kind, description, evidence, evidence_command_id,
boundary_device_id, planned_at, investment_cny, expected_annual_kwh, status, created_by, updated_by, created_at, updated_at)
VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::uuid,$9::uuid,$10,$11,$12,$13,$14::uuid,$15::uuid,$16,$17)`,
			measure.ID, measure.TenantID, measure.SiteID, measure.Name, string(measure.Kind), measure.Description, measure.Evidence, measure.EvidenceCommandID,
			measure.BoundaryDeviceID, measure.PlannedAt, measure.InvestmentCNY, measure.ExpectedAnnualKWh, string(measure.Status), measure.CreatedBy, measure.UpdatedBy, measure.CreatedAt, measure.UpdatedAt)
		if err != nil {
			return fmt.Errorf("insert savings measure: %w", err)
		}
		return nil
	})
}

func (store *PostgresStore) UpdateMeasure(ctx context.Context, measure Measure) error {
	return store.scoped(ctx, measure.TenantID, measure.SiteID, false, func(tx pgx.Tx) error {
		args := append([]any{measure.ID, measure.TenantID, measure.SiteID, measure.ImplementedAt, measure.EndedAt, string(measure.Status),
			measure.UpdatedBy, measure.UpdatedAt}, baselineArgs(measure.Baseline)...)
		tag, err := tx.Exec(ctx, `UPDATE core_registry.savings_measures SET
implemented_at=$4, ended_at=$5, status=$6, updated_by=$7::uuid, updated_at=$8,
baseline_from=$9, baseline_to=$10, baseline_intercept_kwh=$11, baseline_slope=$12, baseline_samples=$13, baseline_expected_hours=$14,
baseline_cv_rmse=$15, baseline_nmbe=$16, baseline_trusted=$17, baseline_reason=$18,
baseline_model_kind=$19, baseline_wet_bulb_slope=$20, baseline_r_squared=$21, baseline_mean_wet_bulb_c=$22
WHERE tenant_id=$2::uuid AND site_id=$3::uuid AND id=$1::uuid`, args...)
		if err != nil {
			return overlapError(fmt.Errorf("update savings measure: %w", err))
		}
		if tag.RowsAffected() != 1 {
			return ErrMeasureNotFound
		}
		return nil
	})
}

func (store *PostgresStore) Measure(ctx context.Context, tenantID, siteID, id string) (Measure, error) {
	if !uuidPattern.MatchString(id) {
		return Measure{}, ErrMeasureNotFound
	}
	var measure Measure
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		var err error
		measure, err = scanMeasure(tx.QueryRow(ctx, `SELECT `+measureColumns+` FROM core_registry.savings_measures
WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND id=$3::uuid`, tenantID, siteID, id))
		return err
	})
	return measure, err
}

func (store *PostgresStore) Measures(ctx context.Context, tenantID, siteID string) ([]Measure, error) {
	measures := []Measure{}
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+measureColumns+` FROM core_registry.savings_measures
WHERE tenant_id=$1::uuid AND site_id=$2::uuid ORDER BY planned_at DESC, id DESC LIMIT 200`, tenantID, siteID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			measure, err := scanMeasure(rows)
			if err != nil {
				return err
			}
			measures = append(measures, measure)
		}
		return rows.Err()
	})
	return measures, err
}

func (store *PostgresStore) InsertDailyResult(ctx context.Context, result DailyResult) error {
	return store.scoped(ctx, result.TenantID, result.SiteID, false, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO core_registry.savings_daily_results(tenant_id, site_id, measure_id, day, expected_hours, hours, unpriced_hours,
adjusted_baseline_kwh, actual_kwh, avoided_kwh, avoided_cost, plant_kwh,
mean_wet_bulb_c, mean_dry_bulb_c, mean_load_ratio, ai_closed_loop_share, verified_at)
VALUES ($1::uuid,$2::uuid,$3::uuid,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
ON CONFLICT (tenant_id, site_id, measure_id, day) DO UPDATE SET
expected_hours = EXCLUDED.expected_hours,
hours = EXCLUDED.hours,
unpriced_hours = EXCLUDED.unpriced_hours,
adjusted_baseline_kwh = EXCLUDED.adjusted_baseline_kwh,
actual_kwh = EXCLUDED.actual_kwh,
avoided_kwh = EXCLUDED.avoided_kwh,
avoided_cost = EXCLUDED.avoided_cost,
plant_kwh = EXCLUDED.plant_kwh,
mean_wet_bulb_c = EXCLUDED.mean_wet_bulb_c,
mean_dry_bulb_c = EXCLUDED.mean_dry_bulb_c,
mean_load_ratio = EXCLUDED.mean_load_ratio,
ai_closed_loop_share = EXCLUDED.ai_closed_loop_share,
verified_at = EXCLUDED.verified_at`,
			result.TenantID, result.SiteID, result.MeasureID, result.Day, result.ExpectedHours, result.Hours, result.UnpricedHours,
			result.AdjustedBaselineKWh, result.ActualKWh, result.AvoidedKWh, result.AvoidedCost, result.PlantKWh,
			result.MeanWetBulbC, result.MeanDryBulbC, result.MeanLoadRatio, result.AIClosedLoopShare, result.VerifiedAt)
		if err != nil {
			return fmt.Errorf("upsert savings day: %w", err)
		}
		return nil
	})
}

func (store *PostgresStore) DailyResults(ctx context.Context, tenantID, siteID, measureID string) ([]DailyResult, error) {
	results := []DailyResult{}
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+dailyColumns+`
FROM core_registry.savings_daily_results WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND measure_id=$3::uuid ORDER BY day`, tenantID, siteID, measureID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			result := DailyResult{TenantID: tenantID, SiteID: siteID}
			if err := rows.Scan(&result.MeasureID, &result.Day, &result.ExpectedHours, &result.Hours, &result.UnpricedHours,
				&result.AdjustedBaselineKWh, &result.ActualKWh, &result.AvoidedKWh, &result.AvoidedCost, &result.PlantKWh,
				&result.MeanWetBulbC, &result.MeanDryBulbC, &result.MeanLoadRatio, &result.AIClosedLoopShare, &result.VerifiedAt); err != nil {
				return err
			}
			results = append(results, result)
		}
		return rows.Err()
	})
	return results, err
}

// SiteClock reads the Site's timezone.
func (store *PostgresStore) SiteClock(ctx context.Context, tenantID, siteID string) (SiteClock, error) {
	var clock SiteClock
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		var timezone string
		if err := tx.QueryRow(ctx, `SELECT timezone FROM core_registry.sites WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantID, siteID).Scan(&timezone); err != nil {
			return fmt.Errorf("read Site timezone: %w", err)
		}
		location, err := time.LoadLocation(timezone)
		clock.Location = location
		return err
	})
	return clock, err
}

// ControlTickSamples reads recorded optimization control ticks for a Site in [from, to).
func (store *PostgresStore) ControlTickSamples(ctx context.Context, tenantID, siteID string, from, to time.Time) ([]analyticsmodel.ControlTickSample, error) {
	from, to = from.UTC(), to.UTC()
	if from.IsZero() || to.IsZero() || !from.Before(to) {
		return nil, fmt.Errorf("%w: the comparison period must have a valid start before end", ErrInvalidMeasure)
	}
	samples := []analyticsmodel.ControlTickSample{}
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT control_mode, outdoor_wet_bulb_c, cooling_load_kw, chiller_power_kw, observed_cop
FROM core_registry.optimization_control_ticks
WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND recorded_at >= $3 AND recorded_at < $4
ORDER BY recorded_at ASC`, tenantID, siteID, from, to)
		if err != nil {
			return fmt.Errorf("read control tick samples: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var mode string
			sample := analyticsmodel.ControlTickSample{DurationHours: 0.25}
			if err := rows.Scan(
				&mode,
				&sample.OutdoorWetBulbC,
				&sample.CoolingLoadKW,
				&sample.ChillerPowerKW,
				&sample.ObservedCOP,
			); err != nil {
				return fmt.Errorf("scan control tick sample: %w", err)
			}
			sample.Mode = analyticsmodel.ControlTickMode(mode)
			samples = append(samples, sample)
		}
		return rows.Err()
	})
	return samples, err
}
