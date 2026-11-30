package commandservice

import (
	"context"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
)

func (m *MemoryAuthorityStore) List(_ context.Context, tenantID, siteID string, limit int) ([]commandmodel.CommandIntent, error) {
	return m.listFiltered(tenantID, siteID, limit, false)
}

func (m *MemoryAuthorityStore) ListOpen(_ context.Context, tenantID, siteID string, limit int) ([]commandmodel.CommandIntent, error) {
	return m.listFiltered(tenantID, siteID, limit, true)
}

func isOpenIntentStatus(status commandmodel.IntentStatus) bool {
	switch status {
	case commandmodel.IntentSubmitted,
		commandmodel.IntentValidating,
		commandmodel.IntentAwaitingApproval,
		commandmodel.IntentApproved,
		commandmodel.IntentQueued,
		commandmodel.IntentDispatching,
		commandmodel.IntentOutcomeUnknown:
		return true
	default:
		return false
	}
}

func (m *MemoryAuthorityStore) listFiltered(tenantID, siteID string, limit int, openOnly bool) ([]commandmodel.CommandIntent, error) {
	m.mu.Lock()
	listErr := m.ListErr
	ids := append([]string(nil), m.order...)
	m.mu.Unlock()
	if listErr != nil {
		return nil, listErr
	}
	if limit <= 0 {
		limit = 50
	}
	out := make([]commandmodel.CommandIntent, 0, limit)
	for i := len(ids) - 1; i >= 0 && len(out) < limit; i-- {
		intent, err := m.svc.Get(ids[i])
		if err != nil || intent.TenantID != tenantID || intent.SiteID != siteID {
			continue
		}
		if openOnly && !isOpenIntentStatus(intent.Status) {
			continue
		}
		out = append(out, intent)
	}
	return out, nil
}
