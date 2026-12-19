package fdd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

func (store *PostgresStore) InsertCommissioningInspection(ctx context.Context, inspection CommissioningInspection) error {
	if store == nil || store.pool == nil {
		return errors.New("FDD postgres store is unavailable")
	}
	checksRaw, err := json.Marshal(inspection.Checks)
	if err != nil {
		return fmt.Errorf("encode commissioning checks: %w", err)
	}
	tx, err := store.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = fddScope(ctx, tx, inspection.TenantID, inspection.SiteID); err != nil {
		return err
	}
	var createdBy any
	if inspection.CreatedBy != "" {
		createdBy = inspection.CreatedBy
	}
	_, err = tx.Exec(ctx, `INSERT INTO core_registry.site_commissioning_inspections(
id, tenant_id, site_id, window_from, window_to, overall_status, checks, created_by, created_at)
VALUES($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::jsonb, $8::uuid, $9)`,
		inspection.ID, inspection.TenantID, inspection.SiteID,
		inspection.WindowFrom.UTC(), inspection.WindowTo.UTC(),
		string(inspection.OverallStatus), string(checksRaw), createdBy, inspection.CreatedAt.UTC())
	if err != nil {
		return fmt.Errorf("insert commissioning inspection: %w", err)
	}
	return tx.Commit(ctx)
}

func (store *PostgresStore) LatestCommissioningInspection(ctx context.Context, tenantID, siteID string) (CommissioningInspection, bool, error) {
	if store == nil || store.pool == nil {
		return CommissioningInspection{}, false, errors.New("FDD postgres store is unavailable")
	}
	tx, err := store.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return CommissioningInspection{}, false, err
	}
	defer tx.Rollback(ctx)
	if err = fddScope(ctx, tx, tenantID, siteID); err != nil {
		return CommissioningInspection{}, false, err
	}
	var (
		inspection    CommissioningInspection
		overallStatus string
		checksRaw     []byte
	)
	err = tx.QueryRow(ctx, `SELECT id::text, tenant_id::text, site_id::text, window_from, window_to,
overall_status, checks::text, COALESCE(created_by::text, ''), created_at
FROM core_registry.site_commissioning_inspections
WHERE tenant_id = $1::uuid AND site_id = $2::uuid
ORDER BY created_at DESC, id DESC
LIMIT 1`, tenantID, siteID).Scan(
		&inspection.ID, &inspection.TenantID, &inspection.SiteID,
		&inspection.WindowFrom, &inspection.WindowTo,
		&overallStatus, &checksRaw, &inspection.CreatedBy, &inspection.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return CommissioningInspection{}, false, tx.Commit(ctx)
	}
	if err != nil {
		return CommissioningInspection{}, false, fmt.Errorf("read latest commissioning inspection: %w", err)
	}
	inspection.OverallStatus = CommissioningStatus(overallStatus)
	if err = json.Unmarshal(checksRaw, &inspection.Checks); err != nil {
		return CommissioningInspection{}, false, fmt.Errorf("decode commissioning checks: %w", err)
	}
	if err = tx.Commit(ctx); err != nil {
		return CommissioningInspection{}, false, err
	}
	return inspection, true, nil
}
