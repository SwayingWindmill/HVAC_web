package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
	"github.com/quanlaihe/hvac-web/libs/identitycontext"
	"github.com/quanlaihe/hvac-web/libs/observability"
	"github.com/quanlaihe/hvac-web/libs/sessionstore"
)

const (
	defaultMVWorkloadID             = "spiffe://hvac.local/mv-service"
	mvCommandStatusPathTemplate     = "/api/v1/sites/{siteId}/savings/command-status/{commandId}"
	candidateDispatchForwardTimeout = 3 * time.Second
)

type CandidateCitationInput struct {
	Source           string  `json:"source"`
	ReferenceID      string  `json:"referenceId"`
	Name             string  `json:"name"`
	Kind             string  `json:"kind"`
	Description      string  `json:"description,omitempty"`
	Evidence         string  `json:"evidence,omitempty"`
	BoundaryDeviceID *string `json:"boundaryDeviceId,omitempty"`
}

type optimizationAutoCommandRequest struct {
	TenantID             string                         `json:"tenantId"`
	DeviceID             string                         `json:"deviceId"`
	PointID              string                         `json:"pointId"`
	Capability           commandmodel.Capability        `json:"capability"`
	Parameters           commandmodel.CommandParameters `json:"parameters,omitempty"`
	VerificationPointKey string                         `json:"verificationPointKey"`
	IdempotencyKey       string                         `json:"idempotencyKey"`
	IsRollback           bool                           `json:"isRollback,omitempty"`
	PreconditionMode     commandmodel.PreconditionMode  `json:"preconditionMode,omitempty"`
	BypassReason         string                         `json:"bypassReason,omitempty"`
	PriorityTier         commandmodel.PriorityTier      `json:"priorityTier,omitempty"`
	CommandSource        commandmodel.CommandSource     `json:"commandSource,omitempty"`
	CurrentState         commandCurrentState            `json:"currentState"`
	CommandGrant         string                         `json:"commandGrant"`
	CandidateCitation    *CandidateCitationInput        `json:"candidateCitation,omitempty"`
}

type mvCommandStatusResponse struct {
	CommandID  string     `json:"commandId"`
	Status     string     `json:"status"`
	ExecutedAt *time.Time `json:"executedAt,omitempty"`
	Settled    bool       `json:"settled"`
}

func validateCandidateCitation(citation *CandidateCitationInput) bool {
	if citation == nil {
		return true
	}
	switch citation.Source {
	case "SUPPLY_SETPOINT", "AUXILIARY_TARGET", "STAGING_STOP", "AUTO_CONTROL", "DEMAND_SHAVING":
	default:
		return false
	}
	switch citation.Kind {
	case "SETPOINT_RESET", "CONTROL_SEQUENCE", "EQUIPMENT_RETROFIT", "OPERATING_SCHEDULE", "OTHER":
	default:
		return false
	}
	ref, name := strings.TrimSpace(citation.ReferenceID), strings.TrimSpace(citation.Name)
	return ref != "" && utf8.RuneCountInString(ref) <= 200 && name != "" && utf8.RuneCountInString(name) <= 100 &&
		utf8.RuneCountInString(citation.Description) <= 2000 && utf8.RuneCountInString(citation.Evidence) <= 200 &&
		(citation.BoundaryDeviceID == nil || isLowerUUID(*citation.BoundaryDeviceID))
}

// IsMVSavingsCommandStatusPath reports whether path targets the workload-only M&V command status
// lookup endpoint served on the Gateway's internal mTLS listener.
func IsMVSavingsCommandStatusPath(path string) bool {
	_, _, ok := matchMVSavingsCommandStatusPath(path)
	return ok
}

func matchMVSavingsCommandStatusPath(path string) (string, string, bool) {
	remainder, ok := strings.CutPrefix(path, "/api/v1/sites/")
	if !ok || strings.HasSuffix(remainder, "/") {
		return "", "", false
	}
	segments := strings.Split(remainder, "/")
	if len(segments) != 4 || segments[1] != "savings" || segments[2] != "command-status" {
		return "", "", false
	}
	siteID, sErr := url.PathUnescape(segments[0])
	commandID, cErr := url.PathUnescape(segments[3])
	if sErr != nil || cErr != nil || siteID == "" || commandID == "" || strings.Contains(siteID, "/") || strings.Contains(commandID, "/") {
		return "", "", false
	}
	return siteID, commandID, true
}

func (h *handler) dispatchInternalWorkloadRoute(writer http.ResponseWriter, request *http.Request) bool {
	if request.URL.Path == InternalOperationsToolAuthorizationPath {
		h.authorizeOperationsTool(writer, request)
		return true
	}
	if siteID, commandID, ok := matchMVSavingsCommandStatusPath(request.URL.Path); ok {
		h.serveMVSavingsCommandStatus(writer, request, siteID, commandID)
		return true
	}
	return false
}
func internalWorkloadLogPath(path string) string {
	if path == InternalOperationsToolAuthorizationPath {
		return path
	}
	if IsMVSavingsCommandStatusPath(path) {
		return mvCommandStatusPathTemplate
	}
	return ""
}
func writeMVErr(w http.ResponseWriter, r *http.Request, status int, code, title, detail string, retry bool) {
	writeProblem(w, r, status, code, title, detail, retry, nil)
}

func (h *handler) serveMVSavingsCommandStatus(w http.ResponseWriter, r *http.Request, siteID, commandID string) {
	if r.Method != http.MethodGet {
		writeMethodNotAllowedFor(w, r, http.MethodGet)
		return
	}
	if hasSessionCredential(r) || strings.TrimSpace(r.Header.Get("X-Forwarded-For")) != "" || strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")) != "" {
		writeMVErr(w, r, http.StatusForbidden, "MV_WORKLOAD_FORBIDDEN", "M&V workload forbidden", "Internal command status lookup cannot be invoked through a user session or edge proxy.", false)
		return
	}
	if spiffeID, _, ok := verifiedTelemetryWorkloadIdentity(r); !ok || spiffeID != defaultMVWorkloadID {
		writeMVErr(w, r, http.StatusForbidden, "MV_WORKLOAD_FORBIDDEN", "M&V workload forbidden", "A verified mv-service mutual TLS workload certificate is required.", false)
		return
	}
	tenantID := strings.TrimSpace(r.Header.Get("X-Tenant-ID"))
	if !isLowerUUIDv7(tenantID) || !isLowerUUIDv7(siteID) || !isLowerUUID(commandID) {
		writeMVErr(w, r, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Command was not found.", false)
		return
	}
	if h.command == nil || h.identity == nil || h.command.baseURL == "" || h.command.httpClient == nil || h.identity.config.DelegationSigner == nil {
		writeMVErr(w, r, http.StatusServiceUnavailable, "COMMAND_UNAVAILABLE", "Command service unavailable", "Command status lookup is not configured on this Gateway.", true)
		return
	}
	readToken, err := h.signMVCommandReadContext(tenantID, commandID)
	if err != nil {
		writeMVErr(w, r, http.StatusServiceUnavailable, "COMMAND_UNAVAILABLE", "Command service unavailable", "Could not sign Command read context.", true)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), h.command.timeout)
	defer cancel()
	upstreamReq, err := http.NewRequestWithContext(ctx, http.MethodGet, h.command.baseURL+internalCommandsPath+"/"+url.PathEscape(commandID), nil)
	if err != nil {
		writeMVErr(w, r, http.StatusServiceUnavailable, "COMMAND_UNAVAILABLE", "Command service unavailable", "Could not construct Command read request.", true)
		return
	}
	upstreamReq.Header.Set("Accept", "application/json, application/problem+json")
	upstreamReq.Header.Set("X-Tenant-ID", tenantID)
	upstreamReq.Header.Set("X-Command-Read-Context", readToken)
	upstreamReq.Header.Set("X-Request-ID", requestIDFromContext(r.Context()))
	observability.InjectHTTP(r.Context(), upstreamReq.Header)
	resp, err := h.command.httpClient.Do(upstreamReq)
	if err != nil {
		writeMVErr(w, r, http.StatusServiceUnavailable, "COMMAND_UNAVAILABLE", "Command service unavailable", "Command Service is temporarily unavailable.", true)
		return
	}
	defer drainAndCloseBody(resp.Body)
	rawBody, err := readBoundedBody(resp.Body, h.command.maxResponseBytes)
	if err != nil {
		writeMVErr(w, r, http.StatusServiceUnavailable, "COMMAND_UNAVAILABLE", "Command service unavailable", "Command Service response exceeded size limit.", true)
		return
	}
	if resp.StatusCode == http.StatusNotFound {
		writeMVErr(w, r, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Command was not found.", false)
		return
	}
	if resp.StatusCode != http.StatusOK {
		h.writeCommandFailure(w, r, commandBackendFailure(resp.StatusCode))
		return
	}
	view, valid := decodeAndValidateCommandView(rawBody)
	if !valid || view.CommandID != commandID || view.TenantID != tenantID || view.SiteID != siteID {
		writeMVErr(w, r, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Command was not found.", false)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, mvCommandStatusFromView(view))
}

func (h *handler) signMVCommandReadContext(tenantID, commandID string) (string, error) {
	now := h.identity.now().UTC()
	ttl := h.identity.config.DelegationTTL
	if ttl <= 0 || ttl > 30*time.Second {
		ttl = 30 * time.Second
	}
	return identitycontext.SignDelegation(h.identity.config.DelegationSigner, identitycontext.DelegationClaims{
		Issuer: h.identity.config.ExecutingWorkloadSPIFFE, Subject: defaultMVWorkloadID, SubjectIssuer: defaultMVWorkloadID,
		ExecutingService: h.identity.config.ExecutingWorkloadSPIFFE, Audience: h.command.backendAudience,
		TenantID: tenantID, Actions: []string{"command:read"}, Scopes: []string{"tenant:" + tenantID, "command:" + commandID},
		PolicyRevision: h.identity.config.PolicyRevision, SessionID: "workload:mv-service",
		IssuedAt: now.Unix(), ExpiresAt: now.Add(ttl).Unix(), TokenID: randomURLToken(16),
	})
}

func mvCommandStatusFromView(view commandView) mvCommandStatusResponse {
	var executedAt *time.Time
	settled := false
	switch view.Status {
	case commandmodel.IntentSucceeded:
		settled = true
		at := view.UpdatedAt.UTC()
		for i := len(view.Transitions) - 1; i >= 0; i-- {
			if view.Transitions[i].ToStatus == commandmodel.IntentSucceeded && !view.Transitions[i].OccurredAt.IsZero() {
				at = view.Transitions[i].OccurredAt.UTC()
				break
			}
		}
		executedAt = &at
	case commandmodel.IntentFailed, commandmodel.IntentRejected, commandmodel.IntentCancelled, commandmodel.IntentExpired:
		settled = true
	}
	return mvCommandStatusResponse{CommandID: view.CommandID, Status: string(view.Status), ExecutedAt: executedAt, Settled: settled}
}

func (h *handler) forwardCandidateDispatch(ctx context.Context, r *http.Request, session bffSession, siteID string, view commandView, citation CandidateCitationInput) {
	if h.intelligence == nil || h.intelligence.mvBaseURL == "" || h.intelligence.ownerHTTPClient == nil || h.identity == nil || h.identity.config.DelegationSigner == nil {
		h.logger.WarnContext(ctx, "mv_candidate_dispatch_skipped", "command_id", view.CommandID, "site_id", siteID, "reason", "mv_client_unconfigured")
		return
	}
	signed, err := h.ownerContext(session, mvOwner, siteID, mvWriteAction, h.identity.config.ExecutingWorkloadSPIFFE)
	if err != nil {
		h.logger.WarnContext(ctx, "mv_candidate_dispatch_sign_failed", "command_id", view.CommandID, "site_id", siteID, "error", err)
		return
	}
	encoded, err := json.Marshal(map[string]any{
		"commandIntentId": view.CommandID, "candidateSource": citation.Source, "candidateRef": strings.TrimSpace(citation.ReferenceID),
		"measureName": strings.TrimSpace(citation.Name), "measureKind": citation.Kind,
		"description": strings.TrimSpace(citation.Description), "evidence": strings.TrimSpace(citation.Evidence), "boundaryDeviceId": citation.BoundaryDeviceID,
	})
	if err != nil {
		return
	}
	fwdCtx, cancel := context.WithTimeout(ctx, candidateDispatchForwardTimeout)
	defer cancel()
	upstream, err := http.NewRequestWithContext(fwdCtx, http.MethodPost, h.intelligence.mvBaseURL+"/v1/sites/"+url.PathEscape(siteID)+"/savings/candidate-dispatches", bytes.NewReader(encoded))
	if err != nil {
		return
	}
	upstream.Header.Set("Content-Type", "application/json")
	upstream.Header.Set("Accept", "application/json")
	upstream.Header.Set(mvOwner.header, signed)
	upstream.Header.Set("X-Request-ID", requestIDFromContext(r.Context()))
	observability.InjectHTTP(ctx, upstream.Header)
	resp, err := h.intelligence.ownerHTTPClient.Do(upstream)
	if err != nil {
		h.logger.WarnContext(ctx, "mv_candidate_dispatch_failed", "command_id", view.CommandID, "site_id", siteID, "error", err)
		return
	}
	defer drainAndCloseBody(resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		h.logger.WarnContext(ctx, "mv_candidate_dispatch_rejected", "command_id", view.CommandID, "site_id", siteID, "status", resp.StatusCode)
	}
}
func (h *handler) forwardWorkloadCandidateDispatch(ctx context.Context, r *http.Request, tenantID, siteID, actorID string, view commandView, citation CandidateCitationInput) {
	if !isLowerUUID(actorID) {
		h.logger.WarnContext(ctx, "mv_candidate_dispatch_skipped", "command_id", view.CommandID, "site_id", siteID, "reason", "invalid_actor_id")
		return
	}
	h.forwardCandidateDispatch(ctx, r, bffSession{Session: sessionstore.Session{
		ID: "workload:optimization-service", TenantID: tenantID,
		Principal: identitycontext.UserPrincipal{Subject: actorID, Issuer: defaultOptimizationWorkloadID},
		ExpiresAt: h.identity.now().UTC().Add(30 * time.Second),
	}}, siteID, view, citation)
}
