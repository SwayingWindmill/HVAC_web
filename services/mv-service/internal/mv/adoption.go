package mv

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/quanlaihe/hvac-web/libs/workloadtls"
)

type CandidateSource string

const (
	CandidateSourceSupplySetpoint  CandidateSource = "SUPPLY_SETPOINT"
	CandidateSourceAuxiliaryTarget CandidateSource = "AUXILIARY_TARGET"
	CandidateSourceStagingStop     CandidateSource = "STAGING_STOP"
	CandidateSourceAutoControl     CandidateSource = "AUTO_CONTROL"
	CandidateSourceDemandShaving   CandidateSource = "DEMAND_SHAVING"
)

type AdoptionStatus string

const (
	AdoptionStatusPendingCommand      AdoptionStatus = "PENDING_COMMAND"
	AdoptionStatusAdopted             AdoptionStatus = "ADOPTED"
	AdoptionStatusJoinedActiveMeasure AdoptionStatus = "JOINED_ACTIVE_MEASURE"
	AdoptionStatusCommandFailed       AdoptionStatus = "COMMAND_FAILED"
)

const (
	defaultAdoptionReconcileLimit = 100
	defaultCommandStatusTimeout   = 5 * time.Second
	maxCommandStatusResponseBytes = int64(64 << 10)
)

var (
	ErrCandidateStoreUnavailable = errors.New("candidate dispatch store is not configured")
	ErrInvalidCandidateDispatch  = errors.New("candidate dispatch input is invalid")
)

type CandidateDispatch struct {
	TenantID          string          `json:"tenantId"`
	SiteID            string          `json:"siteId"`
	CommandIntentID   string          `json:"commandIntentId"`
	CandidateSource   CandidateSource `json:"candidateSource"`
	CandidateRef      string          `json:"candidateRef"`
	MeasureName       string          `json:"measureName"`
	MeasureKind       Kind            `json:"measureKind"`
	Description       string          `json:"description"`
	Evidence          string          `json:"evidence"`
	BoundaryDeviceID  *string         `json:"boundaryDeviceId"`
	ActorID           string          `json:"actorId"`
	AdoptionStatus    AdoptionStatus  `json:"adoptionStatus"`
	AdoptedMeasureID  *string         `json:"adoptedMeasureId"`
	FailureReason     *string         `json:"failureReason"`
	CommandExecutedAt *time.Time      `json:"commandExecutedAt"`
	CreatedAt         time.Time       `json:"createdAt"`
	UpdatedAt         time.Time       `json:"updatedAt"`
}

type CandidateDispatchInput struct {
	TenantID         string
	SiteID           string
	CommandIntentID  string
	CandidateSource  CandidateSource
	CandidateRef     string
	MeasureName      string
	MeasureKind      Kind
	Description      string
	Evidence         string
	BoundaryDeviceID *string
	ActorID          string
}

func (input CandidateDispatchInput) validate() error {
	switch {
	case !uuidPattern.MatchString(input.TenantID) || !uuidPattern.MatchString(input.SiteID) ||
		!uuidPattern.MatchString(input.CommandIntentID) || !uuidPattern.MatchString(input.ActorID):
		return fmt.Errorf("%w: tenant, site, command intent and actor must be UUIDs", ErrInvalidCandidateDispatch)
	case !validCandidateSource(input.CandidateSource):
		return fmt.Errorf("%w: candidate source %q is unknown", ErrInvalidCandidateDispatch, input.CandidateSource)
	case strings.TrimSpace(input.CandidateRef) == "" || utf8.RuneCountInString(strings.TrimSpace(input.CandidateRef)) > 200:
		return fmt.Errorf("%w: candidate reference must be 1-200 characters", ErrInvalidCandidateDispatch)
	case strings.TrimSpace(input.MeasureName) == "" || utf8.RuneCountInString(strings.TrimSpace(input.MeasureName)) > 100:
		return fmt.Errorf("%w: measure name must be 1-100 characters", ErrInvalidCandidateDispatch)
	case !validMeasureKind(input.MeasureKind):
		return fmt.Errorf("%w: measure kind %q is unknown", ErrInvalidCandidateDispatch, input.MeasureKind)
	case utf8.RuneCountInString(input.Description) > 2000 || utf8.RuneCountInString(input.Evidence) > 200:
		return fmt.Errorf("%w: description or evidence is too long", ErrInvalidCandidateDispatch)
	case input.BoundaryDeviceID != nil && !uuidPattern.MatchString(*input.BoundaryDeviceID):
		return fmt.Errorf("%w: boundary device must be a UUID", ErrInvalidCandidateDispatch)
	default:
		return nil
	}
}

func validCandidateSource(source CandidateSource) bool {
	switch source {
	case CandidateSourceSupplySetpoint, CandidateSourceAuxiliaryTarget, CandidateSourceStagingStop,
		CandidateSourceAutoControl, CandidateSourceDemandShaving:
		return true
	default:
		return false
	}
}

func validMeasureKind(kind Kind) bool {
	switch kind {
	case KindSetpointReset, KindControlSequence, KindEquipmentRetrofit, KindOperatingSchedule, KindOther:
		return true
	default:
		return false
	}
}

type CandidateDispatchStore interface {
	// InsertCandidateDispatch stores a PENDING_COMMAND record idempotently. When a row with the
	// same (tenant_id, site_id, command_intent_id) already exists, it returns that row with
	// inserted=false and a nil error.
	InsertCandidateDispatch(ctx context.Context, dispatch CandidateDispatch) (CandidateDispatch, bool, error)
	PendingCandidateDispatches(ctx context.Context, limit int) ([]CandidateDispatch, error)
	UpdateCandidateDispatch(ctx context.Context, dispatch CandidateDispatch) error
}

type CommandOutcome struct {
	CommandID  string     `json:"commandId"`
	Status     string     `json:"status"`
	ExecutedAt *time.Time `json:"executedAt,omitempty"`
	Settled    bool       `json:"settled"`
}

type CommandStatusSource interface {
	CommandOutcome(ctx context.Context, tenantID, siteID, commandID string) (CommandOutcome, error)
}

type GatewayCommandStatusClient struct {
	baseURL string
	client  *http.Client
}

func NewGatewayCommandStatusClient(gatewayURL, certPath, keyPath, caPath string) (*GatewayCommandStatusClient, error) {
	origin := strings.TrimRight(strings.TrimSpace(gatewayURL), "/")
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return nil, errors.New("MV_GATEWAY_URL must be an HTTPS origin without user info")
	}
	client, err := workloadtls.NewHTTPClient(workloadtls.ClientConfig{
		CertificateFiles: &workloadtls.CertificateFiles{CertificatePath: certPath, PrivateKeyPath: keyPath},
		ServerCAPath:     caPath,
		ServerName:       parsed.Hostname(),
		Timeout:          defaultCommandStatusTimeout,
	})
	if err != nil {
		return nil, err
	}
	return &GatewayCommandStatusClient{baseURL: origin, client: client}, nil
}

func NewGatewayCommandStatusClientWithHTTP(gatewayURL string, client *http.Client) (*GatewayCommandStatusClient, error) {
	origin := strings.TrimRight(strings.TrimSpace(gatewayURL), "/")
	if origin == "" || client == nil {
		return nil, errors.New("gateway URL and HTTP client are required")
	}
	return &GatewayCommandStatusClient{baseURL: origin, client: client}, nil
}

func (c *GatewayCommandStatusClient) CloseIdleConnections() {
	if c != nil && c.client != nil {
		c.client.CloseIdleConnections()
	}
}

func (c *GatewayCommandStatusClient) CommandOutcome(ctx context.Context, tenantID, siteID, commandID string) (CommandOutcome, error) {
	if c == nil || c.client == nil {
		return CommandOutcome{}, errors.New("gateway command status client is not configured")
	}
	endpoint := c.baseURL + "/api/v1/sites/" + url.PathEscape(siteID) + "/savings/command-status/" + url.PathEscape(commandID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return CommandOutcome{}, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Tenant-ID", tenantID)
	resp, err := c.client.Do(req)
	if err != nil {
		return CommandOutcome{}, fmt.Errorf("fetch command status: %w", err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode != http.StatusOK {
		return CommandOutcome{}, fmt.Errorf("gateway command status returned %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxCommandStatusResponseBytes+1))
	if err != nil || int64(len(raw)) > maxCommandStatusResponseBytes {
		return CommandOutcome{}, errors.New("gateway command status response exceeded size limit")
	}
	var outcome CommandOutcome
	if err := json.Unmarshal(raw, &outcome); err != nil {
		return CommandOutcome{}, fmt.Errorf("decode gateway command status: %w", err)
	}
	if outcome.CommandID != commandID {
		return CommandOutcome{}, fmt.Errorf("gateway command status mismatch: got %q want %q", outcome.CommandID, commandID)
	}
	return outcome, nil
}

type ReconcileSummary struct {
	Checked  int
	Adopted  int
	Joined   int
	Failed   int
	Deferred int
}

type adoptionSiteKey struct {
	tenantID string
	siteID   string
}

type succeededDispatch struct {
	dispatch   CandidateDispatch
	executedAt time.Time
}

func (service *Service) WithCandidateDispatchStore(store CandidateDispatchStore) *Service {
	service.dispatches = store
	return service
}

func (service *Service) WithCommandStatusSource(source CommandStatusSource) *Service {
	service.commands = source
	return service
}

func (service *Service) HasCommandStatusSource() bool {
	return service != nil && service.commands != nil
}

func (service *Service) RegisterCandidateDispatch(ctx context.Context, input CandidateDispatchInput) (CandidateDispatch, bool, error) {
	if err := input.validate(); err != nil {
		return CandidateDispatch{}, false, err
	}
	if service.dispatches == nil {
		return CandidateDispatch{}, false, ErrCandidateStoreUnavailable
	}
	now := service.now().UTC()
	var boundary *string
	if input.BoundaryDeviceID != nil {
		value := *input.BoundaryDeviceID
		boundary = &value
	}
	dispatch := CandidateDispatch{
		TenantID:         input.TenantID,
		SiteID:           input.SiteID,
		CommandIntentID:  input.CommandIntentID,
		CandidateSource:  input.CandidateSource,
		CandidateRef:     strings.TrimSpace(input.CandidateRef),
		MeasureName:      strings.TrimSpace(input.MeasureName),
		MeasureKind:      input.MeasureKind,
		Description:      strings.TrimSpace(input.Description),
		Evidence:         strings.TrimSpace(input.Evidence),
		BoundaryDeviceID: boundary,
		ActorID:          input.ActorID,
		AdoptionStatus:   AdoptionStatusPendingCommand,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	return service.dispatches.InsertCandidateDispatch(ctx, dispatch)
}

func (service *Service) siteAdoptionMutex(key adoptionSiteKey) *sync.Mutex {
	service.siteLocksMu.Lock()
	defer service.siteLocksMu.Unlock()
	if service.siteLocks == nil {
		service.siteLocks = make(map[adoptionSiteKey]*sync.Mutex)
	}
	lock, ok := service.siteLocks[key]
	if !ok {
		lock = &sync.Mutex{}
		service.siteLocks[key] = lock
	}
	return lock
}

// ReconcilePendingCandidateDispatches polls command outcomes via CommandStatusSource, groups
// pending dispatches by (tenant, site), marks terminal failures, and processes succeeded commands
// chronologically inside a per-site lock so overlapping plant changes join the active measure
// instead of double counting savings (ADR 0021).
func (service *Service) ReconcilePendingCandidateDispatches(ctx context.Context, limit int) (ReconcileSummary, error) {
	var summary ReconcileSummary
	if service == nil || service.dispatches == nil || service.commands == nil {
		return summary, nil
	}
	if limit <= 0 {
		limit = defaultAdoptionReconcileLimit
	}
	pending, err := service.dispatches.PendingCandidateDispatches(ctx, limit)
	if err != nil {
		return summary, fmt.Errorf("list pending candidate dispatches: %w", err)
	}
	if len(pending) == 0 {
		return summary, nil
	}

	var siteOrder []adoptionSiteKey
	grouped := make(map[adoptionSiteKey][]CandidateDispatch)
	for _, dispatch := range pending {
		key := adoptionSiteKey{tenantID: dispatch.TenantID, siteID: dispatch.SiteID}
		if _, exists := grouped[key]; !exists {
			siteOrder = append(siteOrder, key)
		}
		grouped[key] = append(grouped[key], dispatch)
	}

	var firstErr error
	for _, site := range siteOrder {
		if ctx.Err() != nil {
			break
		}
		if err := service.reconcileSiteCandidateDispatches(ctx, site, grouped[site], &summary); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return summary, firstErr
}

func (service *Service) reconcileSiteCandidateDispatches(
	ctx context.Context,
	site adoptionSiteKey,
	dispatches []CandidateDispatch,
	summary *ReconcileSummary,
) error {
	var succeeded []succeededDispatch
	for _, dispatch := range dispatches {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		summary.Checked++
		outcome, err := service.commands.CommandOutcome(ctx, site.tenantID, site.siteID, dispatch.CommandIntentID)
		if err != nil {
			slog.Warn("mv_candidate_command_status_failed", "command_intent_id", dispatch.CommandIntentID, "site_id", site.siteID, "error", err)
			summary.Deferred++
			continue
		}
		switch outcome.Status {
		case "OUTCOME_UNKNOWN":
			summary.Deferred++
		case "FAILED", "REJECTED", "EXPIRED", "CANCELLED":
			now := service.now().UTC()
			if now.Before(dispatch.CreatedAt) {
				now = dispatch.CreatedAt
			}
			reason := outcome.Status
			dispatch.AdoptionStatus = AdoptionStatusCommandFailed
			dispatch.FailureReason = &reason
			dispatch.UpdatedAt = now
			if err := service.dispatches.UpdateCandidateDispatch(ctx, dispatch); err != nil {
				slog.Warn("mv_candidate_mark_failed_error", "command_intent_id", dispatch.CommandIntentID, "error", err)
				summary.Deferred++
				continue
			}
			summary.Failed++
		case "SUCCEEDED":
			if !outcome.Settled || outcome.ExecutedAt == nil || outcome.ExecutedAt.IsZero() {
				summary.Deferred++
				continue
			}
			execAt := outcome.ExecutedAt.UTC()
			if execAt.After(service.now().UTC()) {
				summary.Deferred++
				continue
			}
			succeeded = append(succeeded, succeededDispatch{dispatch: dispatch, executedAt: execAt})
		default:
			summary.Deferred++
		}
	}

	if len(succeeded) == 0 {
		return nil
	}
	slices.SortFunc(succeeded, func(a, b succeededDispatch) int {
		if cmp := a.executedAt.Compare(b.executedAt); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.dispatch.CommandIntentID, b.dispatch.CommandIntentID)
	})

	lock := service.siteAdoptionMutex(site)
	lock.Lock()
	defer lock.Unlock()

	measures, err := service.store.Measures(ctx, site.tenantID, site.siteID)
	if err != nil {
		summary.Deferred += len(succeeded)
		return fmt.Errorf("read measures for candidate adoption: %w", err)
	}
	for _, item := range succeeded {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		service.adoptSucceededDispatch(ctx, item, &measures, summary)
	}
	return nil
}

func (service *Service) adoptSucceededDispatch(
	ctx context.Context,
	item succeededDispatch,
	measures *[]Measure,
	summary *ReconcileSummary,
) {
	dispatch := item.dispatch
	execAt := item.executedAt
	candidateProbe := Measure{BoundaryDeviceID: dispatch.BoundaryDeviceID}

	if idx := findMeasureByCommand(*measures, dispatch.CommandIntentID); idx >= 0 {
		service.adoptExistingMeasure(ctx, dispatch, idx, execAt, candidateProbe, measures, summary)
		return
	}

	if covering := findCoveringMeasure(*measures, candidateProbe, execAt); covering != nil {
		service.finishDispatch(ctx, dispatch, AdoptionStatusJoinedActiveMeasure, covering.ID, execAt, summary)
		return
	}

	cmdID := dispatch.CommandIntentID
	registered, err := service.Register(ctx, MeasureInput{
		TenantID:          dispatch.TenantID,
		SiteID:            dispatch.SiteID,
		Name:              dispatch.MeasureName,
		Kind:              dispatch.MeasureKind,
		Description:       dispatch.Description,
		PlannedAt:         execAt,
		Evidence:          dispatch.Evidence,
		EvidenceCommandID: &cmdID,
		BoundaryDeviceID:  dispatch.BoundaryDeviceID,
		Actor:             dispatch.ActorID,
	})
	if errors.Is(err, ErrCommandCited) {
		if fresh, rErr := service.store.Measures(ctx, dispatch.TenantID, dispatch.SiteID); rErr == nil {
			*measures = fresh
			if idx := findMeasureByCommand(*measures, cmdID); idx >= 0 {
				service.adoptExistingMeasure(ctx, dispatch, idx, execAt, candidateProbe, measures, summary)
				return
			}
		}
		summary.Deferred++
		return
	}
	if err != nil {
		slog.Warn("mv_candidate_register_failed", "command_intent_id", cmdID, "error", err)
		summary.Deferred++
		return
	}
	*measures = append(*measures, registered)

	implemented, err := service.Implement(ctx, dispatch.TenantID, dispatch.SiteID, registered.ID, execAt, dispatch.ActorID)
	if errors.Is(err, ErrReportingOverlap) {
		if fresh, rErr := service.store.Measures(ctx, dispatch.TenantID, dispatch.SiteID); rErr == nil {
			*measures = fresh
			if covering := findCoveringMeasure(*measures, candidateProbe, execAt); covering != nil {
				service.finishDispatch(ctx, dispatch, AdoptionStatusJoinedActiveMeasure, covering.ID, execAt, summary)
				return
			}
		}
		summary.Deferred++
		return
	}
	if err != nil {
		slog.Warn("mv_candidate_implement_failed", "command_intent_id", cmdID, "measure_id", registered.ID, "error", err)
		summary.Deferred++
		return
	}
	if idx := findMeasureByCommand(*measures, cmdID); idx >= 0 {
		(*measures)[idx] = implemented
	}
	service.finishDispatch(ctx, dispatch, AdoptionStatusAdopted, implemented.ID, execAt, summary)
}

func (service *Service) adoptExistingMeasure(
	ctx context.Context,
	dispatch CandidateDispatch,
	idx int,
	execAt time.Time,
	candidateProbe Measure,
	measures *[]Measure,
	summary *ReconcileSummary,
) {
	existing := (*measures)[idx]
	if existing.Status == StatusPlanned {
		implemented, err := service.Implement(ctx, dispatch.TenantID, dispatch.SiteID, existing.ID, execAt, dispatch.ActorID)
		if errors.Is(err, ErrReportingOverlap) {
			if fresh, rErr := service.store.Measures(ctx, dispatch.TenantID, dispatch.SiteID); rErr == nil {
				*measures = fresh
			}
			if covering := findCoveringMeasure(*measures, candidateProbe, execAt); covering != nil {
				service.finishDispatch(ctx, dispatch, AdoptionStatusJoinedActiveMeasure, covering.ID, execAt, summary)
				return
			}
			summary.Deferred++
			return
		}
		if err != nil {
			slog.Warn("mv_candidate_implement_retry_failed", "command_intent_id", dispatch.CommandIntentID, "measure_id", existing.ID, "error", err)
			summary.Deferred++
			return
		}
		(*measures)[idx] = implemented
		existing = implemented
	}
	service.finishDispatch(ctx, dispatch, AdoptionStatusAdopted, existing.ID, execAt, summary)
}

func (service *Service) finishDispatch(
	ctx context.Context,
	dispatch CandidateDispatch,
	status AdoptionStatus,
	measureID string,
	execAt time.Time,
	summary *ReconcileSummary,
) {
	now := service.now().UTC()
	if now.Before(dispatch.CreatedAt) {
		now = dispatch.CreatedAt
	}
	dispatch.AdoptionStatus = status
	dispatch.AdoptedMeasureID = &measureID
	dispatch.CommandExecutedAt = &execAt
	dispatch.FailureReason = nil
	dispatch.UpdatedAt = now
	if err := service.dispatches.UpdateCandidateDispatch(ctx, dispatch); err != nil {
		slog.Warn("mv_candidate_update_failed", "command_intent_id", dispatch.CommandIntentID, "status", status, "error", err)
		summary.Deferred++
		return
	}
	if status == AdoptionStatusJoinedActiveMeasure {
		summary.Joined++
		return
	}
	summary.Adopted++
}

func findMeasureByCommand(measures []Measure, commandID string) int {
	for idx, measure := range measures {
		if measure.EvidenceCommandID != nil && *measure.EvidenceCommandID == commandID {
			return idx
		}
	}
	return -1
}

func findCoveringMeasure(measures []Measure, candidate Measure, executedAt time.Time) *Measure {
	for idx := range measures {
		other := &measures[idx]
		if other.ImplementedAt != nil && !other.ImplementedAt.After(executedAt) &&
			(other.EndedAt == nil || other.EndedAt.After(executedAt)) &&
			sharesBoundary(*other, candidate) {
			return other
		}
	}
	return nil
}

func (handler *HTTPHandler) registerCandidateDispatch(writer http.ResponseWriter, request *http.Request) {
	site := siteOf(request)
	var input struct {
		CommandIntentID  string          `json:"commandIntentId"`
		CandidateSource  CandidateSource `json:"candidateSource"`
		CandidateRef     string          `json:"candidateRef"`
		MeasureName      string          `json:"measureName"`
		MeasureKind      Kind            `json:"measureKind"`
		Description      string          `json:"description"`
		Evidence         string          `json:"evidence"`
		BoundaryDeviceID *string         `json:"boundaryDeviceId"`
	}
	if err := decodeMVJSON(request.Body, &input); err != nil {
		writeMVError(writer, ErrInvalidCandidateDispatch)
		return
	}
	dispatch, inserted, err := handler.service.RegisterCandidateDispatch(request.Context(), CandidateDispatchInput{
		TenantID:         site.TenantID,
		SiteID:           site.SiteID,
		CommandIntentID:  input.CommandIntentID,
		CandidateSource:  input.CandidateSource,
		CandidateRef:     input.CandidateRef,
		MeasureName:      input.MeasureName,
		MeasureKind:      input.MeasureKind,
		Description:      input.Description,
		Evidence:         input.Evidence,
		BoundaryDeviceID: input.BoundaryDeviceID,
		ActorID:          site.Subject,
	})
	if err != nil {
		if errors.Is(err, ErrInvalidCandidateDispatch) {
			writeMVJSON(writer, http.StatusBadRequest, map[string]any{"code": "savings_request_invalid", "status": http.StatusBadRequest})
			return
		}
		if errors.Is(err, ErrCandidateStoreUnavailable) {
			writeMVJSON(writer, http.StatusServiceUnavailable, map[string]any{"code": "savings_unavailable", "status": http.StatusServiceUnavailable})
			return
		}
		writeMVError(writer, err)
		return
	}
	status := http.StatusOK
	if inserted {
		status = http.StatusCreated
	}
	writeMVJSON(writer, status, dispatch)
}
