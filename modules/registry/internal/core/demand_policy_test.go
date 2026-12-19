package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/quanlaihe/hvac-web/libs/registryauth"
)

type memoryDemandPolicyBackend struct {
	fakeRegistryStore
	RegistryWriter
	mu             sync.Mutex
	policies       map[string]SiteDemandPolicy
	idempKeys      map[string]memoryDemandPolicyIdemp
	auditFacts     []string
	outboxPayloads []map[string]any
	seq            int
}

type memoryDemandPolicyIdemp struct {
	digest string
	policy SiteDemandPolicy
}

func newMemoryDemandPolicyBackend() *memoryDemandPolicyBackend {
	return &memoryDemandPolicyBackend{
		fakeRegistryStore: fakeRegistryStore{
			site: Site{
				ID: testSiteA1, TenantID: testTenantA, Code: "songyaxuan", DisplayName: "Songyaxuan", Timezone: "Asia/Shanghai", Status: "ACTIVE",
			},
		},
		policies:  map[string]SiteDemandPolicy{},
		idempKeys: map[string]memoryDemandPolicyIdemp{},
	}
}

func (b *memoryDemandPolicyBackend) visible(claims registryauth.GrantClaims, siteID string) bool {
	if siteID != testSiteA1 || !registryauth.ScopeAllows(claims, siteID) {
		return false
	}
	return true
}

func (b *memoryDemandPolicyBackend) GetSiteDemandPolicy(_ context.Context, claims registryauth.GrantClaims, siteID string) (SiteDemandPolicy, error) {
	if !validUUIDv7(siteID) {
		return SiteDemandPolicy{}, ErrNotFound
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.visible(claims, siteID) {
		return SiteDemandPolicy{}, ErrNotFound
	}
	if policy, ok := b.policies[siteID]; ok {
		return policy, nil
	}
	return defaultSiteDemandPolicy(claims.TenantID, siteID), nil
}

func (b *memoryDemandPolicyBackend) UpsertSiteDemandPolicy(_ context.Context, claims registryauth.GrantClaims, input SiteDemandPolicyMutation) (SiteDemandPolicy, bool, error) {
	if !billingManageAllowed(claims) {
		return SiteDemandPolicy{}, false, ErrMutationForbidden
	}
	normalized, err := input.normalize()
	if err != nil {
		return SiteDemandPolicy{}, false, err
	}
	raw, _ := json.Marshal(input)
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])

	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.visible(claims, normalized.siteID) {
		return SiteDemandPolicy{}, false, ErrNotFound
	}
	if existingKey, ok := b.idempKeys[input.Meta.IdempotencyKey]; ok {
		if existingKey.digest != digest {
			return SiteDemandPolicy{}, false, ErrIdempotencyConflict
		}
		return existingKey.policy, true, nil
	}
	current, exists := b.policies[normalized.siteID]
	currentRev := int64(0)
	if exists {
		currentRev = current.Revision
	}
	if input.Meta.ExpectedRevision != currentRev {
		return SiteDemandPolicy{}, false, ErrRevisionConflict
	}
	b.seq++
	now := formatInstant(time.Date(2026, 12, 19, 8, 0, b.seq, 0, time.UTC))
	createdAt := now
	if exists && current.CreatedAt != nil {
		createdAt = *current.CreatedAt
	}
	updatedBy := claims.PrincipalID
	saved := SiteDemandPolicy{
		TenantID:                    claims.TenantID,
		SiteID:                      normalized.siteID,
		Enabled:                     normalized.enabled,
		BillingMode:                 normalized.billingMode,
		MonthlyDemandRatePerKW:      normalized.monthlyDemandRatePerKW,
		ContractDemandKW:            normalized.contractDemandKW,
		TargetDemandKW:              normalized.targetDemandKW,
		WarningShare:                normalized.warningShare,
		StaggerStartIntervalMinutes: normalized.staggerStartIntervalMinutes,
		Note:                        normalized.note,
		Revision:                    currentRev + 1,
		UpdatedBy:                   &updatedBy,
		UpdatedByDisplay:            normalizeActorDisplay(normalized.actorDisplayName, claims.PrincipalID),
		CreatedAt:                   &createdAt,
		UpdatedAt:                   &now,
	}
	b.policies[normalized.siteID] = saved
	b.idempKeys[input.Meta.IdempotencyKey] = memoryDemandPolicyIdemp{digest: digest, policy: saved}
	b.auditFacts = append(b.auditFacts, demandPolicyAuditResourceType)
	b.outboxPayloads = append(b.outboxPayloads, map[string]any{
		"siteId": normalized.siteID, "enabled": normalized.enabled, "billingMode": normalized.billingMode,
		"monthlyDemandRatePerKW": normalized.monthlyDemandRatePerKW, "contractDemandKW": normalized.contractDemandKW,
		"targetDemandKW": normalized.targetDemandKW, "warningShare": normalized.warningShare,
		"staggerStartIntervalMinutes": normalized.staggerStartIntervalMinutes, "revision": saved.Revision,
	})
	return saved, false, nil
}

func TestDemandPolicyValidation(t *testing.T) {
	valid := SiteDemandPolicyMutation{
		SiteID:                 testSiteA1,
		Enabled:                true,
		BillingMode:            "MONTHLY_MAX_KW",
		MonthlyDemandRatePerKW: 38.5,
		ContractDemandKW:       float64Ptr(1200),
		TargetDemandKW:         950,
		Meta: MutationMeta{
			ExpectedRevision: 0,
			IdempotencyKey:   "demand-policy-init-001",
			Reason:           "Initialize site demand cap",
		},
	}
	norm, err := valid.normalize()
	if err != nil {
		t.Fatalf("valid demand policy rejected: %v", err)
	}
	if norm.warningShare != defaultDemandWarningShare || norm.staggerStartIntervalMinutes != defaultDemandStaggerStartMinutes {
		t.Fatalf("defaults not applied: %+v", norm)
	}
	badWarning := 1.2
	subScaleWarning := 0.00001
	zeroContract := 0.0
	subScaleContract := 0.001
	badStagger := 121
	cases := []struct {
		name  string
		build func() SiteDemandPolicyMutation
	}{
		{"invalid billing mode", func() SiteDemandPolicyMutation { m := valid; m.BillingMode = "DAILY_MAX"; return m }},
		{"negative monthly rate", func() SiteDemandPolicyMutation { m := valid; m.MonthlyDemandRatePerKW = -1; return m }},
		{"zero contract demand", func() SiteDemandPolicyMutation { m := valid; m.ContractDemandKW = &zeroContract; return m }},
		{"contract demand rounds to zero", func() SiteDemandPolicyMutation {
			m := valid
			m.ContractDemandKW = &subScaleContract
			m.TargetDemandKW = 0
			return m
		}},
		{"target exceeds contract", func() SiteDemandPolicyMutation { m := valid; m.TargetDemandKW = 1300; return m }},
		{"rounded target exceeds rounded contract", func() SiteDemandPolicyMutation {
			m := valid
			m.ContractDemandKW = float64Ptr(900.124)
			m.TargetDemandKW = 900.125
			return m
		}},
		{"warning share above 1", func() SiteDemandPolicyMutation { m := valid; m.WarningShare = &badWarning; return m }},
		{"warning share rounds to zero", func() SiteDemandPolicyMutation { m := valid; m.WarningShare = &subScaleWarning; return m }},
		{"stagger above 120", func() SiteDemandPolicyMutation { m := valid; m.StaggerStartIntervalMinutes = &badStagger; return m }},
		{"empty reason", func() SiteDemandPolicyMutation { m := valid; m.Meta.Reason = "   "; return m }},
		{"bad idempotency key", func() SiteDemandPolicyMutation { m := valid; m.Meta.IdempotencyKey = "short"; return m }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.build().Validate(); !errors.Is(err, ErrInvalidMutation) {
				t.Fatalf("%s err = %v, want ErrInvalidMutation", tc.name, err)
			}
		})
	}
	roundedInput := valid
	roundedInput.MonthlyDemandRatePerKW = 38.51235
	roundedInput.ContractDemandKW = float64Ptr(1200.005)
	roundedInput.TargetDemandKW = 900.129
	roundedInput.WarningShare = float64Ptr(0.88885)
	roundedNorm, err := roundedInput.normalize()
	if err != nil {
		t.Fatalf("rounded demand policy rejected: %v", err)
	}
	if roundedNorm.monthlyDemandRatePerKW != 38.5124 || roundedNorm.monthlyDemandRateText != "38.5124" ||
		roundedNorm.contractDemandKW == nil || *roundedNorm.contractDemandKW != 1200.01 || *roundedNorm.contractDemandText != "1200.01" ||
		roundedNorm.targetDemandKW != 900.13 || roundedNorm.targetDemandText != "900.13" ||
		roundedNorm.warningShare != 0.8889 || roundedNorm.warningShareText != "0.8889" {
		t.Fatalf("unexpected rounded normalization: %+v", roundedNorm)
	}
}

func TestCoreHTTPSiteDemandPolicyCRUDLockAndIdempotency(t *testing.T) {
	backend := newMemoryDemandPolicyBackend()
	client := newScheduleHTTPClientWithInterfaces(t, backend, backend)
	readClaims := testGrantClaims(registryauth.ActionSiteRead)
	billingClaims := testGrantClaims(registryauth.ActionBillingManage)
	otherClaims := testGrantClaims(registryauth.ActionDeviceWrite)
	path := RegistryPathPrefix + "sites/" + testSiteA1 + "/accounting/demand-policy"

	if resp := client.do(t, http.MethodGet, path, otherClaims, "", nil); resp.Code != http.StatusForbidden {
		t.Fatalf("device.write GET demand-policy status=%d, want 403", resp.Code)
	}
	if resp := client.do(t, http.MethodPut, path, readClaims, "", map[string]any{
		"enabled": true, "billingMode": "NONE", "monthlyDemandRatePerKW": 0, "targetDemandKW": 0,
		"meta": map[string]any{"expectedRevision": 0, "idempotencyKey": "demand-policy-deny-1", "reason": "test"},
	}); resp.Code != http.StatusForbidden {
		t.Fatalf("site.read PUT demand-policy status=%d, want 403", resp.Code)
	}

	getDefault := client.do(t, http.MethodGet, path, readClaims, "", nil)
	if getDefault.Code != http.StatusOK {
		t.Fatalf("GET default demand-policy status=%d body=%s", getDefault.Code, getDefault.Body.String())
	}
	var def SiteDemandPolicy
	if err := json.Unmarshal(getDefault.Body.Bytes(), &def); err != nil {
		t.Fatal(err)
	}
	if def.Enabled || def.Revision != 0 || def.BillingMode != "NONE" || def.WarningShare != 0.90 || def.StaggerStartIntervalMinutes != 15 {
		t.Fatalf("unexpected default policy: %+v", def)
	}

	if resp := client.do(t, http.MethodGet, path+"?foo=bar", readClaims, "", nil); resp.Code != http.StatusBadRequest {
		t.Fatalf("GET with query status=%d, want 400", resp.Code)
	}

	for _, tc := range []struct {
		name string
		body map[string]any
	}{
		{"sub-scale contractDemandKW", map[string]any{
			"enabled": true, "billingMode": "MONTHLY_MAX_KW", "monthlyDemandRatePerKW": 38.5, "contractDemandKW": 0.001, "targetDemandKW": 0,
			"meta": map[string]any{"expectedRevision": 0, "idempotencyKey": "demand-policy-sub-c1", "reason": "sub-scale contract"},
		}},
		{"sub-scale warningShare", map[string]any{
			"enabled": true, "billingMode": "MONTHLY_MAX_KW", "monthlyDemandRatePerKW": 38.5, "targetDemandKW": 800, "warningShare": 0.00001,
			"meta": map[string]any{"expectedRevision": 0, "idempotencyKey": "demand-policy-sub-w1", "reason": "sub-scale warning"},
		}},
	} {
		if resp := client.do(t, http.MethodPut, path, billingClaims, "Alice", tc.body); resp.Code != http.StatusBadRequest {
			t.Fatalf("%s status=%d, want 400; body=%s", tc.name, resp.Code, resp.Body.String())
		}
	}

	staleCreate := client.do(t, http.MethodPut, path, billingClaims, "Alice", map[string]any{
		"enabled": true, "billingMode": "MONTHLY_MAX_KW", "monthlyDemandRatePerKW": 38.5, "targetDemandKW": 800,
		"meta": map[string]any{"expectedRevision": 2, "idempotencyKey": "demand-policy-stale-0", "reason": "stale create"},
	})
	if staleCreate.Code != http.StatusConflict {
		t.Fatalf("stale create status=%d, want 409; body=%s", staleCreate.Code, staleCreate.Body.String())
	}

	payload := map[string]any{
		"enabled":                     true,
		"billingMode":                 "MONTHLY_MAX_KW",
		"monthlyDemandRatePerKW":      38.5,
		"contractDemandKW":            1200,
		"targetDemandKW":              900.129,
		"warningShare":                0.88,
		"staggerStartIntervalMinutes": 20,
		"note":                        "Two-part demand cap",
		"meta":                        map[string]any{"expectedRevision": 0, "idempotencyKey": "demand-policy-save-1", "reason": "Enable demand control"},
	}
	save1 := client.do(t, http.MethodPut, path, billingClaims, "Alice", payload)
	if save1.Code != http.StatusOK {
		t.Fatalf("PUT demand-policy create status=%d, want 200; body=%s", save1.Code, save1.Body.String())
	}
	var saved1 SiteDemandPolicy
	if err := json.Unmarshal(save1.Body.Bytes(), &saved1); err != nil {
		t.Fatal(err)
	}
	if !saved1.Enabled || saved1.Revision != 1 || saved1.ContractDemandKW == nil || *saved1.ContractDemandKW != 1200 || saved1.TargetDemandKW != 900.13 {
		t.Fatalf("unexpected saved1: %+v", saved1)
	}

	replay := client.do(t, http.MethodPut, path, billingClaims, "Alice", payload)
	if replay.Code != http.StatusOK || replay.Header().Get("X-Idempotent-Replay") != "true" {
		t.Fatalf("replay status=%d replayHeader=%q body=%s", replay.Code, replay.Header().Get("X-Idempotent-Replay"), replay.Body.String())
	}
	var replayed1 SiteDemandPolicy
	if err := json.Unmarshal(replay.Body.Bytes(), &replayed1); err != nil {
		t.Fatal(err)
	}
	if replayed1.TargetDemandKW != 900.13 {
		t.Fatalf("replayed targetDemandKW=%v, want 900.13", replayed1.TargetDemandKW)
	}
	getSaved := client.do(t, http.MethodGet, path, readClaims, "", nil)
	if getSaved.Code != http.StatusOK {
		t.Fatalf("GET saved demand-policy status=%d body=%s", getSaved.Code, getSaved.Body.String())
	}
	var fetched1 SiteDemandPolicy
	if err := json.Unmarshal(getSaved.Body.Bytes(), &fetched1); err != nil {
		t.Fatal(err)
	}
	if fetched1.TargetDemandKW != 900.13 || len(backend.outboxPayloads) != 1 || backend.outboxPayloads[0]["targetDemandKW"] != 900.13 {
		t.Fatalf("mismatch fetched=%+v outbox=%+v", fetched1, backend.outboxPayloads)
	}

	staleUpdate := client.do(t, http.MethodPut, path, billingClaims, "Bob", map[string]any{
		"enabled": true, "billingMode": "TOU_PERIOD_MAX_KW", "monthlyDemandRatePerKW": 0, "targetDemandKW": 950,
		"meta": map[string]any{"expectedRevision": 0, "idempotencyKey": "demand-policy-stale-1", "reason": "stale update"},
	})
	if staleUpdate.Code != http.StatusConflict {
		t.Fatalf("stale update status=%d, want 409; body=%s", staleUpdate.Code, staleUpdate.Body.String())
	}

	save2 := client.do(t, http.MethodPut, path, billingClaims, "Bob", map[string]any{
		"enabled": true, "billingMode": "TOU_PERIOD_MAX_KW", "monthlyDemandRatePerKW": 0, "contractDemandKW": 1200, "targetDemandKW": 950,
		"meta": map[string]any{"expectedRevision": 1, "idempotencyKey": "demand-policy-save-2", "reason": "Switch to TOU demand billing"},
	})
	if save2.Code != http.StatusOK {
		t.Fatalf("PUT demand-policy update status=%d, want 200; body=%s", save2.Code, save2.Body.String())
	}
	var saved2 SiteDemandPolicy
	if err := json.Unmarshal(save2.Body.Bytes(), &saved2); err != nil {
		t.Fatal(err)
	}
	if saved2.Revision != 2 || saved2.BillingMode != "TOU_PERIOD_MAX_KW" || len(backend.auditFacts) != 2 || backend.auditFacts[1] != "SITE_DEMAND_POLICY" {
		t.Fatalf("unexpected saved2=%+v audits=%v", saved2, backend.auditFacts)
	}
}
