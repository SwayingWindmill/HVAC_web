package fdd

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/quanlaihe/hvac-web/libs/planttwin"
	"github.com/quanlaihe/hvac-web/libs/schedulerjob"
)

// CommissioningCheckCode identifies one cross-sensor physical sanity check run by site commissioning doctor.
type CommissioningCheckCode string

const (
	CommissioningCheckMeterSlaveMismatch    CommissioningCheckCode = "METER_SLAVE_MISMATCH"
	CommissioningCheckSupplyReturnReversed  CommissioningCheckCode = "SUPPLY_RETURN_REVERSED"
	CommissioningCheckEnergyCounterStuck    CommissioningCheckCode = "ENERGY_COUNTER_STUCK"
	CommissioningCheckWirelessProbeDegraded CommissioningCheckCode = "WIRELESS_PROBE_DEGRADED"
)

// CommissioningStatus summarizes the severity or coverage outcome of a commissioning check or inspection.
type CommissioningStatus string

const (
	CommissioningStatusPass                 CommissioningStatus = "PASS"
	CommissioningStatusWarn                 CommissioningStatus = "WARN"
	CommissioningStatusFail                 CommissioningStatus = "FAIL"
	CommissioningStatusInsufficientActivity CommissioningStatus = "INSUFFICIENT_ACTIVITY"

	defaultCommissioningWindow = 24 * time.Hour
	maxCommissioningWindow     = 7 * 24 * time.Hour
	minCommissioningWindow     = time.Hour
)

// ErrCommissioningInspectionNotFound indicates no commissioning inspection has been persisted yet for the site.
var ErrCommissioningInspectionNotFound = errors.New("commissioning inspection not found")

// CommissioningFinding describes one actionable hardware, wiring, or sensor anomaly detected during commissioning.
type CommissioningFinding struct {
	Code            string              `json:"code"`
	Severity        CommissioningStatus `json:"severity"`
	SubjectLabel    string              `json:"subjectLabel"`
	PeerLabel       string              `json:"peerLabel,omitempty"`
	LocationHint    string              `json:"locationHint,omitempty"`
	Message         string              `json:"message"`
	Action          string              `json:"action"`
	EvidenceSummary string              `json:"evidenceSummary,omitempty"`
	MeasuredValue   *float64            `json:"measuredValue,omitempty"`
	PeerCorrelation *float64            `json:"peerCorrelation,omitempty"`
	Unit            string              `json:"unit,omitempty"`
	PointCodes      []string            `json:"pointCodes,omitempty"`
}

// CommissioningCheckResult summarizes one of the four commissioning cross-checks.
type CommissioningCheckResult struct {
	Code         CommissioningCheckCode `json:"code"`
	Title        string                 `json:"title"`
	Status       CommissioningStatus    `json:"status"`
	Summary      string                 `json:"summary"`
	CheckedCount int                    `json:"checkedCount"`
	Findings     []CommissioningFinding `json:"findings"`
}

// CommissioningInspection is one persisted site commissioning inspection snapshot.
type CommissioningInspection struct {
	ID            string                     `json:"id"`
	TenantID      string                     `json:"tenantId"`
	SiteID        string                     `json:"siteId"`
	WindowFrom    time.Time                  `json:"windowFrom"`
	WindowTo      time.Time                  `json:"windowTo"`
	OverallStatus CommissioningStatus        `json:"overallStatus"`
	Checks        []CommissioningCheckResult `json:"checks"`
	CreatedBy     string                     `json:"createdBy,omitempty"`
	CreatedAt     time.Time                  `json:"createdAt"`
}

// CommissioningRequest triggers a site commissioning inspection over [From, To).
type CommissioningRequest struct {
	TenantID  string
	SiteID    string
	From      time.Time
	To        time.Time
	CreatedBy string
}

type commissioningStore interface {
	InsertCommissioningInspection(ctx context.Context, inspection CommissioningInspection) error
	LatestCommissioningInspection(ctx context.Context, tenantID, siteID string) (CommissioningInspection, bool, error)
}

func resolveCommissioningWindow(fallbackEnd time.Time, fromUTC, toUTC *time.Time) (time.Time, time.Time, error) {
	to := fallbackEnd.UTC().Truncate(time.Minute)
	if toUTC != nil {
		to = toUTC.UTC().Truncate(time.Minute)
	}
	from := to.Add(-defaultCommissioningWindow)
	if fromUTC != nil {
		from = fromUTC.UTC().Truncate(time.Minute)
	}
	if from.IsZero() || to.IsZero() || !to.After(from) {
		return time.Time{}, time.Time{}, errors.New("commissioning inspection window is invalid")
	}
	span := to.Sub(from)
	if span < minCommissioningWindow || span > maxCommissioningWindow {
		return time.Time{}, time.Time{}, errors.New("commissioning inspection window must be between 1 hour and 7 days")
	}
	return from, to, nil
}

// InspectCommissioning loads the site's twin and minute-level evidence, evaluates all four
// commissioning cross-checks, and persists the resulting inspection snapshot.
func (service *Service) InspectCommissioning(ctx context.Context, req CommissioningRequest) (CommissioningInspection, error) {
	if !uuidPattern.MatchString(req.TenantID) || !uuidPattern.MatchString(req.SiteID) {
		return CommissioningInspection{}, errors.New("commissioning scope must contain valid UUIDs")
	}
	if req.CreatedBy != "" && !uuidPattern.MatchString(req.CreatedBy) {
		return CommissioningInspection{}, errors.New("commissioning createdBy must be a UUID")
	}
	store, ok := service.store.(commissioningStore)
	if !ok {
		return CommissioningInspection{}, errors.New("FDD store does not support commissioning inspections")
	}
	now := service.now().UTC()
	var fromPtr, toPtr *time.Time
	if !req.From.IsZero() {
		v := req.From
		fromPtr = &v
	}
	if !req.To.IsZero() {
		v := req.To
		toPtr = &v
	}
	from, to, err := resolveCommissioningWindow(now, fromPtr, toPtr)
	if err != nil {
		return CommissioningInspection{}, err
	}
	twin, err := service.twins.LoadSiteTwin(ctx, planttwin.SiteScope{TenantID: req.TenantID, SiteID: req.SiteID}, to)
	if err != nil {
		return CommissioningInspection{}, fmt.Errorf("read site semantic plant twin: %w", err)
	}
	points := CollectCommissioningPoints(twin)
	var samples []Sample
	if len(points) > 0 {
		samples, err = service.evidence.WindowSamples(ctx, WindowQuery{
			TenantID: req.TenantID,
			SiteID:   req.SiteID,
			Points:   points,
			From:     from,
			To:       to,
		})
		if err != nil {
			return CommissioningInspection{}, fmt.Errorf("read commissioning evidence: %w", err)
		}
	}
	inspection := EvaluateCommissioningInspection(twin, samples, from, to)
	id, err := schedulerjob.UUIDv7(now)
	if err != nil {
		return CommissioningInspection{}, err
	}
	inspection.ID = id
	inspection.TenantID = req.TenantID
	inspection.SiteID = req.SiteID
	inspection.CreatedBy = req.CreatedBy
	inspection.CreatedAt = now
	if err = store.InsertCommissioningInspection(ctx, inspection); err != nil {
		return CommissioningInspection{}, fmt.Errorf("persist commissioning inspection: %w", err)
	}
	return inspection, nil
}

// LatestCommissioning returns the most recently persisted commissioning inspection for a site.
func (service *Service) LatestCommissioning(ctx context.Context, tenantID, siteID string) (CommissioningInspection, error) {
	if !uuidPattern.MatchString(tenantID) || !uuidPattern.MatchString(siteID) {
		return CommissioningInspection{}, errors.New("commissioning scope must contain valid UUIDs")
	}
	store, ok := service.store.(commissioningStore)
	if !ok {
		return CommissioningInspection{}, errors.New("FDD store does not support commissioning inspections")
	}
	inspection, found, err := store.LatestCommissioningInspection(ctx, tenantID, siteID)
	if err != nil {
		return CommissioningInspection{}, err
	}
	if !found {
		return CommissioningInspection{}, ErrCommissioningInspectionNotFound
	}
	return inspection, nil
}
