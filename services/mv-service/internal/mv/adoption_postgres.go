package mv

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

var _ CandidateDispatchStore = (*PostgresStore)(nil)

const candidateDispatchColumns = `tenant_id::text, site_id::text, command_intent_id::text, candidate_source, candidate_ref,
measure_name, measure_kind, description, evidence, boundary_device_id::text, actor_id::text,
adoption_status, adopted_measure_id::text, failure_reason, command_executed_at, created_at, updated_at`

func scanCandidateDispatch(row pgx.Row) (CandidateDispatch, error) {
	var d CandidateDispatch
	var source, kind, status string
	err := row.Scan(
		&d.TenantID, &d.SiteID, &d.CommandIntentID, &source, &d.CandidateRef,
		&d.MeasureName, &kind, &d.Description, &d.Evidence, &d.BoundaryDeviceID, &d.ActorID,
		&status, &d.AdoptedMeasureID, &d.FailureReason, &d.CommandExecutedAt, &d.CreatedAt, &d.UpdatedAt,
	)
	if err != nil {
		return CandidateDispatch{}, err
	}
	d.CandidateSource = CandidateSource(source)
	d.MeasureKind = Kind(kind)
	d.AdoptionStatus = AdoptionStatus(status)
	return d, nil
}

func (store *PostgresStore) InsertCandidateDispatch(ctx context.Context, dispatch CandidateDispatch) (CandidateDispatch, bool, error) {
	var stored CandidateDispatch
	var inserted bool
	err := store.scoped(ctx, dispatch.TenantID, dispatch.SiteID, false, func(tx pgx.Tx) error {
		row := tx.QueryRow(ctx, `INSERT INTO core_registry.savings_candidate_dispatches (
tenant_id, site_id, command_intent_id, candidate_source, candidate_ref,
measure_name, measure_kind, description, evidence, boundary_device_id, actor_id,
adoption_status, adopted_measure_id, failure_reason, command_executed_at, created_at, updated_at
) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::uuid,$11::uuid,$12,$13::uuid,$14,$15,$16,$17)
ON CONFLICT (tenant_id, site_id, command_intent_id) DO NOTHING
RETURNING `+candidateDispatchColumns,
			dispatch.TenantID, dispatch.SiteID, dispatch.CommandIntentID, string(dispatch.CandidateSource), dispatch.CandidateRef,
			dispatch.MeasureName, string(dispatch.MeasureKind), dispatch.Description, dispatch.Evidence, dispatch.BoundaryDeviceID, dispatch.ActorID,
			string(dispatch.AdoptionStatus), dispatch.AdoptedMeasureID, dispatch.FailureReason, dispatch.CommandExecutedAt, dispatch.CreatedAt, dispatch.UpdatedAt,
		)
		var scanErr error
		stored, scanErr = scanCandidateDispatch(row)
		if scanErr == nil {
			inserted = true
			return nil
		}
		if !errors.Is(scanErr, pgx.ErrNoRows) {
			return fmt.Errorf("insert candidate dispatch: %w", scanErr)
		}
		stored, scanErr = scanCandidateDispatch(tx.QueryRow(ctx, `SELECT `+candidateDispatchColumns+`
FROM core_registry.savings_candidate_dispatches
WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND command_intent_id = $3::uuid`,
			dispatch.TenantID, dispatch.SiteID, dispatch.CommandIntentID,
		))
		if scanErr != nil {
			return fmt.Errorf("read existing candidate dispatch: %w", scanErr)
		}
		inserted = false
		return nil
	})
	return stored, inserted, err
}

func (store *PostgresStore) PendingCandidateDispatches(ctx context.Context, limit int) ([]CandidateDispatch, error) {
	if limit <= 0 {
		limit = defaultAdoptionReconcileLimit
	}
	rows, err := store.pool.Query(ctx, `SELECT `+candidateDispatchColumns+`
FROM core_registry.savings_candidate_dispatches
WHERE adoption_status = 'PENDING_COMMAND'
ORDER BY created_at ASC, command_intent_id ASC
LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("query pending candidate dispatches: %w", err)
	}
	defer rows.Close()
	result := []CandidateDispatch{}
	for rows.Next() {
		item, err := scanCandidateDispatch(rows)
		if err != nil {
			return nil, fmt.Errorf("scan pending candidate dispatch: %w", err)
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (store *PostgresStore) UpdateCandidateDispatch(ctx context.Context, dispatch CandidateDispatch) error {
	return store.scoped(ctx, dispatch.TenantID, dispatch.SiteID, false, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE core_registry.savings_candidate_dispatches SET
adoption_status = $4,
adopted_measure_id = $5::uuid,
failure_reason = $6,
command_executed_at = $7,
updated_at = $8
WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND command_intent_id = $3::uuid`,
			dispatch.TenantID, dispatch.SiteID, dispatch.CommandIntentID,
			string(dispatch.AdoptionStatus), dispatch.AdoptedMeasureID, dispatch.FailureReason, dispatch.CommandExecutedAt, dispatch.UpdatedAt,
		)
		if err != nil {
			return fmt.Errorf("update candidate dispatch: %w", err)
		}
		if tag.RowsAffected() != 1 {
			return errors.New("candidate dispatch not found")
		}
		return nil
	})
}
