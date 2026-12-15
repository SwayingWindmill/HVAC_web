package iam

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/libs/uuidv7"
)

func availableTenants(facts AuthorizationFacts, now time.Time) []identitycontext.TenantMembershipSummary {
	if !facts.Found || facts.Principal.Status != FactStatusActive {
		return nil
	}
	seen := map[string]struct{}{}
	tenants := make([]identitycontext.TenantMembershipSummary, 0, len(facts.Memberships))
	for _, membership := range facts.Memberships {
		tenantID := strings.TrimSpace(membership.TenantID)
		if tenantID == "" || membership.Status != FactStatusActive || !factEffective(membership.ValidFrom, membership.ValidTo, now) {
			continue
		}
		if membership.TenantStatus != "" && membership.TenantStatus != FactStatusActive {
			continue
		}
		if _, duplicate := seen[tenantID]; duplicate {
			continue
		}
		seen[tenantID] = struct{}{}
		code := strings.TrimSpace(membership.TenantCode)
		displayName := strings.TrimSpace(membership.TenantDisplayName)
		if displayName == "" {
			displayName = code
		}
		if displayName == "" {
			displayName = tenantID
		}
		tenants = append(tenants, identitycontext.TenantMembershipSummary{
			TenantID:    tenantID,
			Code:        code,
			DisplayName: displayName,
		})
	}
	sort.Slice(tenants, func(i, j int) bool {
		if tenants[i].DisplayName != tenants[j].DisplayName {
			return tenants[i].DisplayName < tenants[j].DisplayName
		}
		if tenants[i].Code != tenants[j].Code {
			return tenants[i].Code < tenants[j].Code
		}
		return tenants[i].TenantID < tenants[j].TenantID
	})
	return tenants
}

func effectiveDefaultSiteID(facts AuthorizationFacts, tenantID string, now time.Time) string {
	tenantID = strings.TrimSpace(tenantID)
	if active, _ := facts.member(tenantID, now); !active {
		return ""
	}
	var defaultSiteID string
	for _, membership := range facts.Memberships {
		if strings.TrimSpace(membership.TenantID) != tenantID || membership.Status != FactStatusActive || !factEffective(membership.ValidFrom, membership.ValidTo, now) {
			continue
		}
		if membership.TenantStatus != "" && membership.TenantStatus != FactStatusActive {
			continue
		}
		defaultSiteID = strings.TrimSpace(membership.TenantDefaultSiteID)
		break
	}
	if defaultSiteID == "" {
		return ""
	}
	allowed, _ := facts.sitesGranting(tenantID, string(identitycontext.CapabilitySiteRead), now)
	for _, siteID := range allowed {
		if siteID == defaultSiteID {
			return defaultSiteID
		}
	}
	return ""
}

func applyTenantDefaultSiteSet(ctx context.Context, tx pgx.Tx, tenantID string, request AdminMutationRequest, now time.Time) (string, int64, error) {
	if request.ResourceID != "" && request.ResourceID != tenantID {
		return "", 0, ErrAdminResourceNotFound
	}
	siteID := strings.TrimSpace(request.SiteID)
	if siteID != "" {
		if !uuidv7.IsValid(siteID) {
			return "", 0, errors.New("default site id is invalid")
		}
		var status string
		err := tx.QueryRow(ctx, `SELECT status FROM core_registry.sites_v1 WHERE id = $1::uuid AND tenant_id = $2::uuid`, siteID, tenantID).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", 0, ErrAdminResourceNotFound
		}
		if err != nil {
			return "", 0, err
		}
		if status != "ACTIVE" {
			return "", 0, errors.New("default site must be active")
		}
	}
	var revision int64
	if err := tx.QueryRow(ctx, `SELECT revision FROM iam.tenants WHERE id = $1::uuid FOR UPDATE`, tenantID).Scan(&revision); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", 0, ErrAdminResourceNotFound
		}
		return "", 0, err
	}
	if request.ExpectedRevision > 0 && revision != request.ExpectedRevision {
		return "", 0, ErrAdminRevisionConflict
	}
	revision++
	_, err := tx.Exec(ctx, `
UPDATE iam.tenants
SET default_site_id = NULLIF($2, '')::uuid,
    revision = $3,
    updated_at = $4
WHERE id = $1::uuid
`, tenantID, siteID, revision, now.UTC())
	return tenantID, revision, err
}
