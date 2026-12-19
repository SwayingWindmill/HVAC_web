package mv

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

func (store *PostgresStore) LoadDemandSavingsContext(ctx context.Context, tenantID, siteID, billingMonth string) (DemandSavingsContext, error) {
	if !billingMonthPattern.MatchString(billingMonth) {
		return DemandSavingsContext{}, fmt.Errorf("%w: billing month must match YYYY-MM", ErrInvalidMeasure)
	}
	out := DemandSavingsContext{Policy: tariffmodel.SiteDemandPolicy{BillingMode: tariffmodel.DemandBillingNone, WarningShare: 0.90}}
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		var timezone string
		if err := tx.QueryRow(ctx, `SELECT timezone FROM core_registry.sites WHERE tenant_id=$1::uuid AND id=$2::uuid`, tenantID, siteID).Scan(&timezone); err != nil {
			return fmt.Errorf("read Site timezone: %w", err)
		}
		loc, err := time.LoadLocation(timezone)
		if err != nil {
			return err
		}
		out.Location = loc
		var mode string
		var contractKW *float64
		if err := tx.QueryRow(ctx, `SELECT enabled, billing_mode, monthly_demand_rate_per_kw::float8, contract_demand_kw::float8, target_demand_kw::float8, warning_share::float8, stagger_start_interval_minutes
FROM core_registry.site_demand_policies WHERE tenant_id=$1::uuid AND site_id=$2::uuid`, tenantID, siteID).
			Scan(&out.Policy.Enabled, &mode, &out.Policy.MonthlyDemandRatePerKW, &contractKW, &out.Policy.TargetDemandKW, &out.Policy.WarningShare, &out.Policy.StaggerStartIntervalMinutes); err == nil {
			out.Policy.BillingMode, out.Policy.ContractDemandKW = tariffmodel.DemandBillingMode(mode), contractKW
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("read site demand policy: %w", err)
		}
		if !out.Policy.Enabled || out.Policy.BillingMode == tariffmodel.DemandBillingNone {
			return nil
		}
		monthStart, monthEnd, _ := monthBoundsUTC(billingMonth, loc)
		evalRows, err := tx.Query(ctx, `SELECT evaluated_at, status, billing_mode, effective_ceiling_kw, month_metered_peak_kw, projected_demand_kw, marginal_demand_rate_per_kw, required_reduction_kw
FROM core_registry.optimization_demand_evaluations
WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND evaluated_at >= $3 AND evaluated_at < $4
ORDER BY evaluated_at ASC`, tenantID, siteID, monthStart, monthEnd)
		if err != nil {
			return fmt.Errorf("read demand evaluations: %w", err)
		}
		defer evalRows.Close()
		for evalRows.Next() {
			var ev DemandEvaluationRecord
			var evMode string
			if err := evalRows.Scan(&ev.EvaluatedAt, &ev.Status, &evMode, &ev.EffectiveCeilingKW, &ev.MonthMeteredPeakKW, &ev.ProjectedDemandKW, &ev.MarginalDemandRatePerKW, &ev.RequiredReductionKW); err != nil {
				return err
			}
			ev.BillingMode = tariffmodel.DemandBillingMode(evMode)
			out.Evaluations = append(out.Evaluations, ev)
		}
		if err := evalRows.Err(); err != nil {
			return err
		}
		winStart, winEnd := monthStart.Add(-demandOverlapTolerance), monthEnd.Add(demandOverlapTolerance)
		mRows, err := tx.Query(ctx, `SELECT evidence_command_id::text, implemented_at, ended_at
FROM core_registry.savings_measures
WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND status IN ('IMPLEMENTED','ENDED') AND evidence_command_id IS NOT NULL AND implemented_at IS NOT NULL
  AND implemented_at <= $4 AND (ended_at IS NULL OR ended_at >= $3)`, tenantID, siteID, winStart, winEnd)
		if err != nil {
			return fmt.Errorf("read command-backed measures: %w", err)
		}
		defer mRows.Close()
		for mRows.Next() {
			var cmdID string
			var startedAt time.Time
			var endedAt *time.Time
			if err := mRows.Scan(&cmdID, &startedAt, &endedAt); err != nil {
				return err
			}
			out.Citations = append(out.Citations, DemandCitation{CommandID: cmdID, SourceKind: demandCitationSourceMeasure, StartedAt: startedAt, EndedAt: endedAt})
		}
		if err := mRows.Err(); err != nil {
			return err
		}
		dispatches, err := loadDispatchDemandCitations(ctx, tx, tenantID, siteID, winStart, winEnd)
		if err != nil {
			return err
		}
		out.Citations = append(out.Citations, dispatches...)
		return nil
	})
	return out, err
}

func loadDispatchDemandCitations(ctx context.Context, tx pgx.Tx, tenantID, siteID string, winStart, winEnd time.Time) ([]DemandCitation, error) {
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT to_regclass('core_registry.savings_candidate_dispatches') IS NOT NULL`).Scan(&exists); err != nil || !exists {
		return nil, err
	}
	cols := map[string]bool{}
	rows, err := tx.Query(ctx, `SELECT column_name FROM information_schema.columns WHERE table_schema='core_registry' AND table_name='savings_candidate_dispatches'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("scan savings_candidate_dispatches column: %w", err)
		}
		cols[name] = true
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read savings_candidate_dispatches columns: %w", err)
	}
	rows.Close()
	kindCol, timeCol := "", ""
	for _, candidate := range []string{"source_kind", "candidate_kind", "kind"} {
		if cols[candidate] {
			kindCol = candidate
			break
		}
	}
	for _, candidate := range []string{"dispatched_at", "created_at"} {
		if cols[candidate] {
			timeCol = candidate
			break
		}
	}
	if !cols["tenant_id"] || !cols["site_id"] || !cols["command_id"] || kindCol == "" || timeCol == "" {
		return nil, nil
	}
	query := fmt.Sprintf(`SELECT command_id::text, %s FROM core_registry.savings_candidate_dispatches
WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND command_id IS NOT NULL AND %s = 'DEMAND_SHAVING' AND %s >= $3 AND %s <= $4`, timeCol, kindCol, timeCol, timeCol)
	cRows, err := tx.Query(ctx, query, tenantID, siteID, winStart, winEnd)
	if err != nil {
		return nil, fmt.Errorf("read demand-shaving dispatch citations: %w", err)
	}
	defer cRows.Close()
	var citations []DemandCitation
	for cRows.Next() {
		var cmdID string
		var dispatchedAt time.Time
		if err := cRows.Scan(&cmdID, &dispatchedAt); err != nil {
			return nil, err
		}
		citations = append(citations, DemandCitation{CommandID: cmdID, SourceKind: demandCitationSourceDispatch, StartedAt: dispatchedAt})
	}
	return citations, cRows.Err()
}

func (store *PostgresStore) SaveMonthlyDemandResult(ctx context.Context, result MonthlyDemandResult) error {
	if !billingMonthPattern.MatchString(result.BillingMonth) {
		return fmt.Errorf("%w: billing month must match YYYY-MM", ErrInvalidMeasure)
	}
	return store.scoped(ctx, result.TenantID, result.SiteID, false, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO core_registry.savings_monthly_demand_results (
tenant_id, site_id, billing_month, billing_mode, counterfactual_peak_kw, target_ceiling_kw, actual_billed_peak_kw,
avoided_demand_kw, demand_rate_per_kw, avoided_demand_cost_cny, verified_shaving_commands, verified_at)
VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
ON CONFLICT (tenant_id, site_id, billing_month) DO UPDATE SET
billing_mode = EXCLUDED.billing_mode,
counterfactual_peak_kw = EXCLUDED.counterfactual_peak_kw,
target_ceiling_kw = EXCLUDED.target_ceiling_kw,
actual_billed_peak_kw = EXCLUDED.actual_billed_peak_kw,
avoided_demand_kw = EXCLUDED.avoided_demand_kw,
demand_rate_per_kw = EXCLUDED.demand_rate_per_kw,
avoided_demand_cost_cny = EXCLUDED.avoided_demand_cost_cny,
verified_shaving_commands = EXCLUDED.verified_shaving_commands,
verified_at = EXCLUDED.verified_at`,
			result.TenantID, result.SiteID, result.BillingMonth, result.BillingMode,
			result.CounterfactualPeakKW, result.TargetCeilingKW, result.ActualBilledPeakKW,
			result.AvoidedDemandKW, result.DemandRatePerKW, result.AvoidedDemandCostCNY,
			result.VerifiedShavingCommands, result.VerifiedAt.UTC())
		if err != nil {
			return fmt.Errorf("upsert monthly demand savings: %w", err)
		}
		return nil
	})
}

func (store *PostgresStore) ListMonthlyDemandResults(ctx context.Context, tenantID, siteID string) ([]MonthlyDemandResult, error) {
	results := []MonthlyDemandResult{}
	err := store.scoped(ctx, tenantID, siteID, true, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT billing_month, billing_mode, counterfactual_peak_kw, target_ceiling_kw, actual_billed_peak_kw,
avoided_demand_kw, demand_rate_per_kw, avoided_demand_cost_cny, verified_shaving_commands, verified_at
FROM core_registry.savings_monthly_demand_results
WHERE tenant_id=$1::uuid AND site_id=$2::uuid
ORDER BY billing_month DESC LIMIT 120`, tenantID, siteID)
		if err != nil {
			return fmt.Errorf("list monthly demand savings: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			row := MonthlyDemandResult{TenantID: tenantID, SiteID: siteID}
			if err := rows.Scan(&row.BillingMonth, &row.BillingMode, &row.CounterfactualPeakKW, &row.TargetCeilingKW,
				&row.ActualBilledPeakKW, &row.AvoidedDemandKW, &row.DemandRatePerKW, &row.AvoidedDemandCostCNY,
				&row.VerifiedShavingCommands, &row.VerifiedAt); err != nil {
				return err
			}
			results = append(results, row)
		}
		return rows.Err()
	})
	return results, err
}
