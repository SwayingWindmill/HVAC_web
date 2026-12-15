package iam_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/modules/iam/internal/iam"
)

const (
	defaultSiteTestTenantID          = "018f1d00-0000-7000-8000-000000000072"
	defaultSiteTestAdminPrincipalID  = "018f1e00-2000-7000-8000-000000000072"
	defaultSiteTestViewerPrincipalID = "018f1e00-2000-7000-8000-000000000073"
	defaultSiteTestSiteAID           = "018f1e00-1000-7000-8000-000000000072"
	defaultSiteTestSiteBID           = "018f1e00-1000-7000-8000-000000000073"
	defaultSiteTestInactiveSiteID    = "018f1e00-1000-7000-8000-000000000074"
)

func TestPostgresTenantDefaultSiteAdminMutationAndVisibility(t *testing.T) {
	adminURL := requiredIAMPostgresEnv(t, "S1_ADMIN_DATABASE_URL")
	adminStoreURL := requiredIAMPostgresEnv(t, "S1_IAM_ADMIN_DATABASE_URL")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	setup, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer setup.Close()

	if _, err := setup.Exec(ctx, `
INSERT INTO iam.tenants (id, code, display_name, timezone, currency, country, status, revision, created_at, updated_at)
VALUES ($1::uuid, 'tenant-default-site-it', 'Default Site IT', 'Asia/Shanghai', 'CNY', 'CN', 'ACTIVE', 1, now() - interval '1 hour', now() - interval '1 hour')
ON CONFLICT (id) DO NOTHING
`, defaultSiteTestTenantID); err != nil {
		t.Fatal(err)
	}
	if _, err := setup.Exec(ctx, `
INSERT INTO iam.authorization_revisions (tenant_id, revision, updated_at)
VALUES ($1::uuid, 1, now())
ON CONFLICT (tenant_id) DO NOTHING
`, defaultSiteTestTenantID); err != nil {
		t.Fatal(err)
	}
	if _, err := setup.Exec(ctx, `
INSERT INTO iam.policies (id, tenant_id, policy_key, policy_revision, status, document, created_at, updated_at)
VALUES ('018f1e00-2500-7000-8000-000000000072', $1::uuid, 'registry-read', 1, 'ACTIVE', '{}'::jsonb, now() - interval '1 hour', now() - interval '1 hour')
ON CONFLICT (id) DO NOTHING
`, defaultSiteTestTenantID); err != nil {
		t.Fatal(err)
	}
	for _, site := range []struct {
		id, code, name, status string
	}{
		{defaultSiteTestSiteAID, "default-site-a", "Default Site A", "ACTIVE"},
		{defaultSiteTestSiteBID, "default-site-b", "Default Site B", "ACTIVE"},
		{defaultSiteTestInactiveSiteID, "default-site-inactive", "Inactive Site", "INACTIVE"},
	} {
		if _, err := setup.Exec(ctx, `
INSERT INTO core_registry.sites (id, tenant_id, code, display_name, timezone, status, revision, created_at, updated_at)
VALUES ($1::uuid, $2::uuid, $3, $4, 'Asia/Shanghai', $5, 1, now(), now())
ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status
`, site.id, defaultSiteTestTenantID, site.code, site.name, site.status); err != nil {
			t.Fatal(err)
		}
	}
	for _, principal := range []struct {
		id, subject, name, email string
	}{
		{defaultSiteTestAdminPrincipalID, "default-site-admin-it", "Default Admin IT", "default-admin@example.test"},
		{defaultSiteTestViewerPrincipalID, "default-site-viewer-it", "Default Viewer IT", "default-viewer@example.test"},
	} {
		if _, err := setup.Exec(ctx, `
INSERT INTO iam.principals (id, external_issuer, external_subject, display_name, email, status, revision, created_at, updated_at)
VALUES ($1::uuid, $2, $3, $4, $5, 'ACTIVE', 1, now(), now())
ON CONFLICT (id) DO NOTHING
`, principal.id, postgresFixtureIssuer, principal.subject, principal.name, principal.email); err != nil {
			t.Fatal(err)
		}
	}
	for _, membership := range []struct {
		id, principalID string
	}{
		{"018f1e00-2100-7000-8000-000000000072", defaultSiteTestAdminPrincipalID},
		{"018f1e00-2100-7000-8000-000000000073", defaultSiteTestViewerPrincipalID},
	} {
		if _, err := setup.Exec(ctx, `
INSERT INTO iam.tenant_memberships (id, tenant_id, principal_id, status, valid_from, revision, created_at, updated_at)
VALUES ($1::uuid, $2::uuid, $3::uuid, 'ACTIVE', timestamptz '2026-01-01T00:00:00Z', 1, now(), now())
ON CONFLICT (tenant_id, principal_id) DO NOTHING
`, membership.id, defaultSiteTestTenantID, membership.principalID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := setup.Exec(ctx, `
INSERT INTO iam.role_bindings (id, tenant_id, principal_id, role_template_id, status, valid_from, revision, created_at, updated_at)
VALUES ('018f1e00-2200-7000-8000-000000000072', $1::uuid, $2::uuid, $3::uuid, 'ACTIVE', timestamptz '2026-01-01T00:00:00Z', 1, now(), now())
ON CONFLICT (id) DO NOTHING
`, defaultSiteTestTenantID, defaultSiteTestAdminPrincipalID, adminRoleTemplateID); err != nil {
		t.Fatal(err)
	}
	if _, err := setup.Exec(ctx, `
INSERT INTO iam.role_bindings (id, tenant_id, principal_id, site_id, role_template_id, status, valid_from, revision, created_at, updated_at)
VALUES ('018f1e00-2200-7000-8000-000000000073', $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'ACTIVE', timestamptz '2026-01-01T00:00:00Z', 1, now(), now())
ON CONFLICT (id) DO NOTHING
`, defaultSiteTestTenantID, defaultSiteTestViewerPrincipalID, defaultSiteTestSiteAID, viewerRoleTemplateID); err != nil {
		t.Fatal(err)
	}

	adminStore, err := iam.OpenPostgresAdminStore(ctx, adminStoreURL)
	if err != nil {
		t.Fatal(err)
	}
	defer adminStore.Close()
	authStore := openPostgresAuthorizationStore(t, ctx)

	actor := iam.AdminActor{
		SubjectIssuer: postgresFixtureIssuer,
		Subject:       "default-site-admin-it",
		TenantID:      defaultSiteTestTenantID,
		CorrelationID: "it-default-site",
		TraceID:       "it-default-site",
		OccurredAt:    time.Now().UTC(),
	}

	// Reject unknown site and inactive site.
	if _, err := adminStore.ApplyMutation(ctx, actor, iam.AdminMutationRequest{
		Operation: "tenant.default-site.set",
		SiteID:    "01900000-0000-7000-8000-999999999999",
	}); !errors.Is(err, iam.ErrAdminResourceNotFound) {
		t.Fatalf("unknown site error = %v, want ErrAdminResourceNotFound", err)
	}
	if _, err := adminStore.ApplyMutation(ctx, actor, iam.AdminMutationRequest{
		Operation: "tenant.default-site.set",
		SiteID:    defaultSiteTestInactiveSiteID,
	}); err == nil {
		t.Fatal("expected inactive site to be rejected")
	}

	// Set default site to Site B as s1_iam_admin.
	if _, err := adminStore.ApplyMutation(ctx, actor, iam.AdminMutationRequest{
		Operation: "tenant.default-site.set",
		SiteID:    defaultSiteTestSiteBID,
	}); err != nil {
		t.Fatalf("set default site: %v", err)
	}

	harness := newIAMHarnessWithConfig(t, func(config *iam.Config) {
		config.AuthorizationStore = authStore
	})
	fetchCurrentPrincipal := func(subject string) identitycontext.InternalPrincipalResponse {
		claims := validIAMClaims(harness.now, subject, "principal:read")
		claims.SubjectIssuer = postgresFixtureIssuer
		claims.TenantID = defaultSiteTestTenantID
		recorder := httptest.NewRecorder()
		harness.handler.ServeHTTP(recorder, harness.request(t, iam.CurrentPrincipalPath, nil, claims, harness.gatewaySigner))
		if recorder.Code != http.StatusOK {
			t.Fatalf("status(%s) = %d; body=%s", subject, recorder.Code, recorder.Body.String())
		}
		var reply identitycontext.InternalPrincipalResponse
		if err := json.NewDecoder(recorder.Body).Decode(&reply); err != nil {
			t.Fatal(err)
		}
		return reply
	}

	if got := fetchCurrentPrincipal("default-site-admin-it").Context.DefaultSiteID; got != defaultSiteTestSiteBID {
		t.Fatalf("admin DefaultSiteID = %q, want %q", got, defaultSiteTestSiteBID)
	}
	if got := fetchCurrentPrincipal("default-site-viewer-it").Context.DefaultSiteID; got != "" {
		t.Fatalf("viewer without access to Site B got DefaultSiteID = %q, want empty", got)
	}

	// Clear default site back to NULL.
	if _, err := adminStore.ApplyMutation(ctx, actor, iam.AdminMutationRequest{
		Operation: "tenant.default-site.set",
		SiteID:    "",
	}); err != nil {
		t.Fatalf("clear default site: %v", err)
	}
	if got := fetchCurrentPrincipal("default-site-admin-it").Context.DefaultSiteID; got != "" {
		t.Fatalf("cleared DefaultSiteID = %q, want empty", got)
	}
}
