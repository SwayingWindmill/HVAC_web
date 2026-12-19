package core

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/quanlaihe/hvac-web/libs/fixedpoint"
	"github.com/quanlaihe/hvac-web/libs/registryauth"
	"github.com/quanlaihe/hvac-web/libs/tariffmodel"
)

const (
	defaultDemandWarningShare        = 0.90
	defaultDemandStaggerStartMinutes = 15
	maxDemandRatePerKW               = 99_999_999.9999
	maxDemandKW                      = 9_999_999_999.99
	maxDemandStaggerStartMinutes     = 120
	maxDemandPolicyNoteRunes         = 1000
	demandPolicyAuditResourceType    = "SITE_DEMAND_POLICY"
	demandPolicyCreatedEventType     = "registry.site-demand-policy.created"
	demandPolicyUpdatedEventType     = "registry.site-demand-policy.updated"
)

// DemandPolicyStore exposes site-level demand policy persistence operations.
type DemandPolicyStore interface {
	GetSiteDemandPolicy(ctx context.Context, claims registryauth.GrantClaims, siteID string) (SiteDemandPolicy, error)
	UpsertSiteDemandPolicy(ctx context.Context, claims registryauth.GrantClaims, input SiteDemandPolicyMutation) (SiteDemandPolicy, bool, error)
}

// SiteDemandPolicy represents a Site's two-part tariff demand control policy.
type SiteDemandPolicy struct {
	TenantID                    string   `json:"tenantId"`
	SiteID                      string   `json:"siteId"`
	Enabled                     bool     `json:"enabled"`
	BillingMode                 string   `json:"billingMode"`
	MonthlyDemandRatePerKW      float64  `json:"monthlyDemandRatePerKW"`
	ContractDemandKW            *float64 `json:"contractDemandKW"`
	TargetDemandKW              float64  `json:"targetDemandKW"`
	WarningShare                float64  `json:"warningShare"`
	StaggerStartIntervalMinutes int      `json:"staggerStartIntervalMinutes"`
	Note                        string   `json:"note"`
	Revision                    int64    `json:"revision"`
	UpdatedBy                   *string  `json:"updatedBy"`
	UpdatedByDisplay            string   `json:"updatedByDisplay"`
	CreatedAt                   *string  `json:"createdAt"`
	UpdatedAt                   *string  `json:"updatedAt"`
}

// SiteDemandPolicyMutation updates a Site's demand control policy with optimistic locking.
type SiteDemandPolicyMutation struct {
	SiteID                      string       `json:"siteId,omitempty"`
	ActorDisplayName            string       `json:"-"`
	Enabled                     bool         `json:"enabled"`
	BillingMode                 string       `json:"billingMode"`
	MonthlyDemandRatePerKW      float64      `json:"monthlyDemandRatePerKW"`
	ContractDemandKW            *float64     `json:"contractDemandKW,omitempty"`
	TargetDemandKW              float64      `json:"targetDemandKW"`
	WarningShare                *float64     `json:"warningShare,omitempty"`
	StaggerStartIntervalMinutes *int         `json:"staggerStartIntervalMinutes,omitempty"`
	Note                        string       `json:"note,omitempty"`
	Meta                        MutationMeta `json:"meta"`
}

type normalizedDemandPolicyInput struct {
	siteID                      string
	enabled                     bool
	billingMode                 string
	monthlyDemandRatePerKW      float64
	monthlyDemandRateText       string
	contractDemandKW            *float64
	contractDemandText          *string
	targetDemandKW              float64
	targetDemandText            string
	warningShare                float64
	warningShareText            string
	staggerStartIntervalMinutes int
	note                        string
	reason                      string
	actorDisplayName            string
}

func defaultSiteDemandPolicy(tenantID, siteID string) SiteDemandPolicy {
	return SiteDemandPolicy{
		TenantID:                    tenantID,
		SiteID:                      siteID,
		BillingMode:                 string(tariffmodel.DemandBillingNone),
		WarningShare:                defaultDemandWarningShare,
		StaggerStartIntervalMinutes: defaultDemandStaggerStartMinutes,
	}
}

func validFiniteDemandBound(value, minVal, maxVal float64, strictMin bool) bool {
	if math.IsNaN(value) || math.IsInf(value, 0) || value > maxVal {
		return false
	}
	if strictMin {
		return value > minVal
	}
	return value >= minVal
}

func normalizeDemandDecimal(value, minVal, maxVal float64, strictMin bool, places int) (float64, string, error) {
	if !validFiniteDemandBound(value, minVal, maxVal, strictMin) {
		return 0, "", ErrInvalidMutation
	}
	text, err := formatDemandDecimal(value, places)
	if err != nil {
		return 0, "", err
	}
	rounded, err := strconv.ParseFloat(text, 64)
	if err != nil || !validFiniteDemandBound(rounded, minVal, maxVal, strictMin) {
		return 0, "", ErrInvalidMutation
	}
	return rounded, text, nil
}

func (input SiteDemandPolicyMutation) normalize() (normalizedDemandPolicyInput, error) {
	trimmedReason := strings.TrimSpace(input.Meta.Reason)
	if !validUUIDv7(input.SiteID) || !writeKeyPattern.MatchString(input.Meta.IdempotencyKey) ||
		trimmedReason == "" || utf8.RuneCountInString(trimmedReason) > 1000 || input.Meta.ExpectedRevision < 0 {
		return normalizedDemandPolicyInput{}, ErrInvalidMutation
	}
	billingMode := strings.TrimSpace(input.BillingMode)
	switch tariffmodel.DemandBillingMode(billingMode) {
	case tariffmodel.DemandBillingNone, tariffmodel.DemandBillingMonthlyMaxKW, tariffmodel.DemandBillingTouPeriodMaxKW:
	default:
		return normalizedDemandPolicyInput{}, ErrInvalidMutation
	}
	rateKW, rateText, err := normalizeDemandDecimal(input.MonthlyDemandRatePerKW, 0, maxDemandRatePerKW, false, 4)
	if err != nil {
		return normalizedDemandPolicyInput{}, err
	}
	targetKW, targetText, err := normalizeDemandDecimal(input.TargetDemandKW, 0, maxDemandKW, false, 2)
	if err != nil {
		return normalizedDemandPolicyInput{}, err
	}
	var contractKW *float64
	var contractText *string
	if input.ContractDemandKW != nil {
		rounded, text, err := normalizeDemandDecimal(*input.ContractDemandKW, 0, maxDemandKW, true, 2)
		if err != nil || targetKW > rounded {
			return normalizedDemandPolicyInput{}, ErrInvalidMutation
		}
		contractKW = &rounded
		contractText = &text
	}
	rawWarningShare := defaultDemandWarningShare
	if input.WarningShare != nil {
		rawWarningShare = *input.WarningShare
	}
	warningShare, warningText, err := normalizeDemandDecimal(rawWarningShare, 0, 1, true, 4)
	if err != nil {
		return normalizedDemandPolicyInput{}, err
	}
	staggerMinutes := defaultDemandStaggerStartMinutes
	if input.StaggerStartIntervalMinutes != nil {
		if *input.StaggerStartIntervalMinutes < 0 || *input.StaggerStartIntervalMinutes > maxDemandStaggerStartMinutes {
			return normalizedDemandPolicyInput{}, ErrInvalidMutation
		}
		staggerMinutes = *input.StaggerStartIntervalMinutes
	}
	trimmedNote := strings.TrimSpace(input.Note)
	if utf8.RuneCountInString(input.Note) > maxDemandPolicyNoteRunes || utf8.RuneCountInString(trimmedNote) > maxDemandPolicyNoteRunes {
		return normalizedDemandPolicyInput{}, ErrInvalidMutation
	}
	return normalizedDemandPolicyInput{
		siteID: input.SiteID, enabled: input.Enabled, billingMode: billingMode,
		monthlyDemandRatePerKW: rateKW, monthlyDemandRateText: rateText,
		contractDemandKW: contractKW, contractDemandText: contractText,
		targetDemandKW: targetKW, targetDemandText: targetText,
		warningShare: warningShare, warningShareText: warningText,
		staggerStartIntervalMinutes: staggerMinutes, note: trimmedNote,
		reason: trimmedReason, actorDisplayName: input.ActorDisplayName,
	}, nil
}

// Validate checks whether the demand policy mutation satisfies all contract invariants.
func (input SiteDemandPolicyMutation) Validate() error {
	_, err := input.normalize()
	return err
}

func formatDemandDecimal(value float64, places int) (string, error) {
	dec, err := fixedpoint.FromFloat64(value)
	if err != nil {
		return "", ErrInvalidMutation
	}
	return dec.FormatFixed(places), nil
}

func parseDemandPolicyRow(tenantID, siteID, rateText, targetText, warningText string, contractText *string, updatedBy string, createdAt, updatedAt time.Time, policy *SiteDemandPolicy) error {
	rate, err := strconv.ParseFloat(rateText, 64)
	if err != nil {
		return fmt.Errorf("parse monthly demand rate: %w", err)
	}
	var contract *float64
	if contractText != nil {
		v, err := strconv.ParseFloat(*contractText, 64)
		if err != nil {
			return fmt.Errorf("parse contract demand kW: %w", err)
		}
		contract = &v
	}
	target, err := strconv.ParseFloat(targetText, 64)
	if err != nil {
		return fmt.Errorf("parse target demand kW: %w", err)
	}
	warningShare, err := strconv.ParseFloat(warningText, 64)
	if err != nil {
		return fmt.Errorf("parse warning share: %w", err)
	}
	createdStr, updatedStr := formatInstant(createdAt), formatInstant(updatedAt)
	policy.TenantID, policy.SiteID = tenantID, siteID
	policy.MonthlyDemandRatePerKW, policy.ContractDemandKW = rate, contract
	policy.TargetDemandKW, policy.WarningShare = target, warningShare
	policy.UpdatedBy, policy.CreatedAt, policy.UpdatedAt = &updatedBy, &createdStr, &updatedStr
	return nil
}

func (store *PostgresStore) GetSiteDemandPolicy(ctx context.Context, claims registryauth.GrantClaims, siteID string) (SiteDemandPolicy, error) {
	if !validUUIDv7(siteID) || !registryauth.ScopeAllows(claims, siteID) {
		return SiteDemandPolicy{}, ErrNotFound
	}
	var policy SiteDemandPolicy
	err := store.withReadTransaction(ctx, claims, func(transaction pgx.Tx) error {
		var tenantID string
		if err := transaction.QueryRow(ctx, `
SELECT tenant_id::text FROM core_registry.sites
WHERE id = $1::uuid AND NOT (id = ANY($2::uuid[]))
`, siteID, postgresUUIDArray(claims.DeniedSiteIDs)).Scan(&tenantID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("verify Site for demand policy read: %w", err)
		}
		var rateText, targetText, warningText, updatedBy string
		var contractText *string
		var createdAt, updatedAt time.Time
		err := transaction.QueryRow(ctx, `
SELECT enabled, billing_mode, monthly_demand_rate_per_kw::text,
       contract_demand_kw::text, target_demand_kw::text, warning_share::text,
       stagger_start_interval_minutes, note, revision,
       updated_by::text, updated_by_display, created_at, updated_at
FROM core_registry.site_demand_policies
WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND NOT (site_id = ANY($3::uuid[]))
`, tenantID, siteID, postgresUUIDArray(claims.DeniedSiteIDs)).Scan(
			&policy.Enabled, &policy.BillingMode, &rateText,
			&contractText, &targetText, &warningText,
			&policy.StaggerStartIntervalMinutes, &policy.Note, &policy.Revision,
			&updatedBy, &policy.UpdatedByDisplay, &createdAt, &updatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			policy = defaultSiteDemandPolicy(tenantID, siteID)
			return nil
		}
		if err != nil {
			return fmt.Errorf("query Site demand policy: %w", err)
		}
		return parseDemandPolicyRow(tenantID, siteID, rateText, targetText, warningText, contractText, updatedBy, createdAt, updatedAt, &policy)
	})
	if err != nil {
		return SiteDemandPolicy{}, err
	}
	return policy, nil
}

func (store *PostgresStore) UpsertSiteDemandPolicy(ctx context.Context, claims registryauth.GrantClaims, input SiteDemandPolicyMutation) (SiteDemandPolicy, bool, error) {
	if !billingManageAllowed(claims) {
		return SiteDemandPolicy{}, false, ErrMutationForbidden
	}
	normalized, err := input.normalize()
	if err != nil {
		return SiteDemandPolicy{}, false, err
	}
	var contractParam any
	if normalized.contractDemandText != nil {
		contractParam = *normalized.contractDemandText
	}
	actorDisplay := normalizeActorDisplay(normalized.actorDisplayName, claims.PrincipalID)

	return runRegistryMutation(ctx, store, claims, registryauth.ActionBillingManage, input.Meta.IdempotencyKey, normalized.reason, input, func(tx pgx.Tx, now time.Time) (mutationRecord[SiteDemandPolicy], error) {
		var siteExists bool
		if err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM core_registry.sites WHERE tenant_id = $1::uuid AND id = $2::uuid AND NOT (id = ANY($3::uuid[])))
`, claims.TenantID, normalized.siteID, postgresUUIDArray(claims.DeniedSiteIDs)).Scan(&siteExists); err != nil {
			return mutationRecord[SiteDemandPolicy]{}, fmt.Errorf("verify Site for demand policy upsert: %w", err)
		}
		if !siteExists {
			return mutationRecord[SiteDemandPolicy]{}, ErrNotFound
		}
		if err := ensureSiteScope(claims, normalized.siteID); err != nil {
			return mutationRecord[SiteDemandPolicy]{}, err
		}

		var currentRevision int64
		var createdAt time.Time
		err := tx.QueryRow(ctx, `
SELECT revision, created_at FROM core_registry.site_demand_policies
WHERE tenant_id = $1::uuid AND site_id = $2::uuid FOR UPDATE
`, claims.TenantID, normalized.siteID).Scan(&currentRevision, &createdAt)

		var nextRevision int64
		var beforeRevision *int64
		eventType := demandPolicyCreatedEventType
		if errors.Is(err, pgx.ErrNoRows) {
			if input.Meta.ExpectedRevision != 0 {
				return mutationRecord[SiteDemandPolicy]{}, ErrRevisionConflict
			}
			createdAt, nextRevision = now, 1
			if _, err := tx.Exec(ctx, `
INSERT INTO core_registry.site_demand_policies (
  tenant_id, site_id, enabled, billing_mode, monthly_demand_rate_per_kw,
  contract_demand_kw, target_demand_kw, warning_share, stagger_start_interval_minutes,
  note, revision, updated_by, updated_by_display, created_at, updated_at
) VALUES ($1::uuid,$2::uuid,$3,$4,$5::numeric(12,4),$6::numeric(12,2),$7::numeric(12,2),$8::numeric(5,4),$9,$10,1,$11::uuid,$12,$13,$13)
`, claims.TenantID, normalized.siteID, normalized.enabled, normalized.billingMode, normalized.monthlyDemandRateText,
				contractParam, normalized.targetDemandText, normalized.warningShareText, normalized.staggerStartIntervalMinutes,
				normalized.note, claims.PrincipalID, actorDisplay, now); err != nil {
				return mutationRecord[SiteDemandPolicy]{}, fmt.Errorf("insert Site demand policy: %w", err)
			}
		} else if err != nil {
			return mutationRecord[SiteDemandPolicy]{}, fmt.Errorf("lock Site demand policy: %w", err)
		} else {
			if currentRevision != input.Meta.ExpectedRevision {
				return mutationRecord[SiteDemandPolicy]{}, ErrRevisionConflict
			}
			beforeRevision, nextRevision, eventType = revisionPointer(currentRevision), currentRevision+1, demandPolicyUpdatedEventType
			tag, err := tx.Exec(ctx, `
UPDATE core_registry.site_demand_policies
SET enabled=$3, billing_mode=$4, monthly_demand_rate_per_kw=$5::numeric(12,4),
    contract_demand_kw=$6::numeric(12,2), target_demand_kw=$7::numeric(12,2), warning_share=$8::numeric(5,4),
    stagger_start_interval_minutes=$9, note=$10, revision=$11,
    updated_by=$12::uuid, updated_by_display=$13, updated_at=$14
WHERE tenant_id=$1::uuid AND site_id=$2::uuid AND revision=$15
`, claims.TenantID, normalized.siteID, normalized.enabled, normalized.billingMode, normalized.monthlyDemandRateText,
				contractParam, normalized.targetDemandText, normalized.warningShareText, normalized.staggerStartIntervalMinutes,
				normalized.note, nextRevision, claims.PrincipalID, actorDisplay, now, currentRevision)
			if err != nil {
				return mutationRecord[SiteDemandPolicy]{}, fmt.Errorf("update Site demand policy: %w", err)
			}
			if tag.RowsAffected() != 1 {
				return mutationRecord[SiteDemandPolicy]{}, ErrRevisionConflict
			}
		}

		createdStr, updatedStr, updatedBy, siteCopy := formatInstant(createdAt), formatInstant(now), claims.PrincipalID, normalized.siteID
		saved := SiteDemandPolicy{
			TenantID: claims.TenantID, SiteID: normalized.siteID, Enabled: normalized.enabled,
			BillingMode: normalized.billingMode, MonthlyDemandRatePerKW: normalized.monthlyDemandRatePerKW,
			ContractDemandKW: normalized.contractDemandKW, TargetDemandKW: normalized.targetDemandKW,
			WarningShare: normalized.warningShare, StaggerStartIntervalMinutes: normalized.staggerStartIntervalMinutes,
			Note: normalized.note, Revision: nextRevision, UpdatedBy: &updatedBy,
			UpdatedByDisplay: actorDisplay, CreatedAt: &createdStr, UpdatedAt: &updatedStr,
		}
		return mutationRecord[SiteDemandPolicy]{
			Result: saved, SiteID: &siteCopy, ResourceType: demandPolicyAuditResourceType,
			ResourceID: normalized.siteID, BeforeRevision: beforeRevision, AfterRevision: revisionPointer(nextRevision),
			EventType: eventType, AggregateVersion: nextRevision,
			Payload: map[string]any{
				"siteId": normalized.siteID, "enabled": normalized.enabled, "billingMode": normalized.billingMode,
				"monthlyDemandRatePerKW": normalized.monthlyDemandRatePerKW, "contractDemandKW": normalized.contractDemandKW,
				"targetDemandKW": normalized.targetDemandKW, "warningShare": normalized.warningShare,
				"staggerStartIntervalMinutes": normalized.staggerStartIntervalMinutes, "revision": nextRevision,
			},
		}, nil
	})
}

var _ DemandPolicyStore = (*PostgresStore)(nil)
