package iam_test

import (
	"testing"

	"github.com/quanlaihe/hvac-web/libs/registryauth"
	"github.com/quanlaihe/hvac-web/modules/iam/internal/iam"
)

func TestIAMEffectiveDefaultSiteAuthorizationFiltering(t *testing.T) {
	tenantReadRole := []iam.RoleAssignment{{
		TenantID:     iam.S1FixtureTenantAID,
		RoleKey:      "viewer",
		Status:       iam.FactStatusActive,
		Capabilities: []string{string(registryauth.ActionRegistryRead)},
	}}

	t.Run("returns configured default site when principal holds site.read", func(t *testing.T) {
		facts := principalFacts(tenantReadRole, nil)
		facts.Memberships = []iam.TenantMembership{{
			TenantID:            iam.S1FixtureTenantAID,
			TenantDefaultSiteID: iam.S1FixtureOwnerASite2ID,
			TenantStatus:        iam.FactStatusActive,
			Status:              iam.FactStatusActive,
		}}
		response := currentPrincipal(t, facts)
		if response.Context.DefaultSiteID != iam.S1FixtureOwnerASite2ID {
			t.Fatalf("DefaultSiteID = %q, want %q", response.Context.DefaultSiteID, iam.S1FixtureOwnerASite2ID)
		}
	})

	t.Run("omits default site when unset or retired from tenant sites", func(t *testing.T) {
		facts := principalFacts(tenantReadRole, nil)
		facts.Memberships = []iam.TenantMembership{{
			TenantID:            iam.S1FixtureTenantAID,
			TenantDefaultSiteID: "01900000-0000-7000-8000-000000000999",
			TenantStatus:        iam.FactStatusActive,
			Status:              iam.FactStatusActive,
		}}
		response := currentPrincipal(t, facts)
		if response.Context.DefaultSiteID != "" {
			t.Fatalf("expected omitted DefaultSiteID for missing/retired site, got %q", response.Context.DefaultSiteID)
		}
	})

	t.Run("omits default site when principal lacks site.read on default site", func(t *testing.T) {
		site1Only := []iam.RoleAssignment{{
			TenantID:     iam.S1FixtureTenantAID,
			SiteID:       iam.S1FixtureOwnerASite1ID,
			RoleKey:      "operator",
			Status:       iam.FactStatusActive,
			Capabilities: []string{string(registryauth.ActionRegistryRead)},
		}}
		facts := principalFacts(site1Only, nil)
		facts.Memberships = []iam.TenantMembership{{
			TenantID:            iam.S1FixtureTenantAID,
			TenantDefaultSiteID: iam.S1FixtureOwnerASite2ID,
			TenantStatus:        iam.FactStatusActive,
			Status:              iam.FactStatusActive,
		}}
		response := currentPrincipal(t, facts)
		if response.Context.DefaultSiteID != "" {
			t.Fatalf("expected omitted DefaultSiteID for unauthorized site, got %q", response.Context.DefaultSiteID)
		}
	})

	t.Run("omits default site when explicit deny blocks site.read on default site", func(t *testing.T) {
		facts := principalFacts(tenantReadRole, []iam.ExplicitDeny{{
			TenantID:   iam.S1FixtureTenantAID,
			SiteID:     iam.S1FixtureOwnerASite2ID,
			Capability: string(registryauth.ActionRegistryRead),
		}})
		facts.Memberships = []iam.TenantMembership{{
			TenantID:            iam.S1FixtureTenantAID,
			TenantDefaultSiteID: iam.S1FixtureOwnerASite2ID,
			TenantStatus:        iam.FactStatusActive,
			Status:              iam.FactStatusActive,
		}}
		response := currentPrincipal(t, facts)
		if response.Context.DefaultSiteID != "" {
			t.Fatalf("expected omitted DefaultSiteID under explicit deny, got %q", response.Context.DefaultSiteID)
		}
	})
}
