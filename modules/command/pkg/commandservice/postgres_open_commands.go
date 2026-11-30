package commandservice

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/quanlaihe/hvac-web/libs/commandmodel"
)

const (
	postgresListCommandsSQL = `
SELECT command_id::text
FROM command_runtime.command_intents
WHERE tenant_id = $1::uuid AND site_id = $2::uuid
ORDER BY created_at DESC, command_id DESC
LIMIT $3
`
	postgresListOpenCommandsSQL = `
SELECT command_id::text
FROM command_runtime.command_intents
WHERE tenant_id = $1::uuid AND site_id = $2::uuid
  AND status IN ('SUBMITTED', 'VALIDATING', 'AWAITING_APPROVAL', 'APPROVED', 'QUEUED', 'DISPATCHING', 'OUTCOME_UNKNOWN')
ORDER BY created_at DESC, command_id DESC
LIMIT $3
`
)

// List reads a Site's newest Commands, each as the full projection Get returns.
func (store *PostgresStore) List(ctx context.Context, tenantID, siteID string, limit int) ([]commandmodel.CommandIntent, error) {
	return store.listBySQL(ctx, tenantID, siteID, limit, postgresListCommandsSQL)
}

// ListOpen reads a Site's newest active or OUTCOME_UNKNOWN Commands without truncation by finished history.
func (store *PostgresStore) ListOpen(ctx context.Context, tenantID, siteID string, limit int) ([]commandmodel.CommandIntent, error) {
	return store.listBySQL(ctx, tenantID, siteID, limit, postgresListOpenCommandsSQL)
}

func (store *PostgresStore) listBySQL(ctx context.Context, tenantID, siteID string, limit int, query string) ([]commandmodel.CommandIntent, error) {
	if store == nil || store.pool == nil {
		return nil, errors.New("command store is closed")
	}
	tx, err := store.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fmt.Errorf("begin command list transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := activateTenant(ctx, tx, tenantID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, query, tenantID, siteID, limit)
	if err != nil {
		return nil, fmt.Errorf("list command intents: %w", err)
	}
	commandIDs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("list command intents: %w", err)
	}
	intents := make([]commandmodel.CommandIntent, 0, len(commandIDs))
	for _, commandID := range commandIDs {
		intent, err := loadIntent(ctx, tx, tenantID, commandID)
		if err != nil {
			return nil, err
		}
		intents = append(intents, intent)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit command list: %w", err)
	}
	return intents, nil
}
