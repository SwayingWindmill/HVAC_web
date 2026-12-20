package fdd

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/quanlaihe/hvac-web/libs/identitycontext"
)

const maxFDDRequestBytes = int64(256 << 10)

type HTTPHandler struct{ service *Service }

// NewHTTPHandler serves FDD to the Gateway, and the Site's findings list to the reader workload,
// each under a context the Gateway signed (#595).
func NewHTTPHandler(service *Service, auth AuthConfig) (http.Handler, error) {
	if service == nil {
		return nil, errors.New("FDD service is required")
	}
	guard, err := newAuthorizer(auth)
	if err != nil {
		return nil, err
	}
	handler := &HTTPHandler{service: service}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/fdd/evaluate/low-delta-t", guard.guard(WriteAction, false, handler.handleEvaluateLowDeltaT))
	mux.HandleFunc("POST /v1/fdd/evaluate/meter-imbalance", guard.guard(WriteAction, false, handler.handleEvaluateMeterImbalance))
	mux.HandleFunc("POST /v1/fdd/evaluate/bypass-mixing", guard.guard(WriteAction, false, handler.handleEvaluateBypassMixing))
	mux.HandleFunc("GET /v1/sites/{siteId}/fdd/rules/low-delta-t", guard.guard(ReadAction, false, ignoreContext(handler.handleCurrentRule)))
	mux.HandleFunc("GET /v1/sites/{siteId}/fdd/findings", guard.guard(ReadAction, true, ignoreContext(handler.handleListFindings)))
	mux.HandleFunc("PATCH /v1/sites/{siteId}/fdd/findings/{findingId}/links", guard.guard(WriteAction, false, ignoreContext(handler.handleLinkFinding)))
	mux.HandleFunc("POST /v1/sites/{siteId}/commissioning/inspect", guard.guard(WriteAction, false, handler.handleInspectCommissioning))
	mux.HandleFunc("GET /v1/sites/{siteId}/commissioning/latest", guard.guard(ReadAction, false, handler.handleLatestCommissioning))
	return mux, nil
}

func ignoreContext(next http.HandlerFunc) func(http.ResponseWriter, *http.Request, identitycontext.SiteContext) {
	return func(writer http.ResponseWriter, request *http.Request, _ identitycontext.SiteContext) {
		next(writer, request)
	}
}

// handleEvaluateLowDeltaT diagnoses a loop now, over the window of the rule in effect, for the
// Tenant and Site the context covers.
func (handler *HTTPHandler) handleEvaluateLowDeltaT(writer http.ResponseWriter, request *http.Request, site identitycontext.SiteContext) {
	var input struct {
		TenantID string `json:"tenantId"`
		SiteID   string `json:"siteId"`
		AssetID  string `json:"assetId"`
		DeviceID string `json:"deviceId"`
	}
	if err := decodeStrictFDDJSON(request.Body, &input); err != nil {
		writeFDDError(writer, http.StatusBadRequest, "fdd_request_invalid")
		return
	}
	if input.TenantID != site.TenantID || input.SiteID != site.SiteID {
		writeFDDError(writer, http.StatusForbidden, "fdd_context_invalid")
		return
	}
	result, err := handler.service.EvaluateLowDeltaT(request.Context(), EvaluationRequest{
		TenantID: input.TenantID, SiteID: input.SiteID, AssetID: input.AssetID, DeviceID: input.DeviceID, At: handler.service.now().UTC(),
	})
	if errors.Is(err, ErrRuleNotFound) {
		writeFDDError(writer, http.StatusConflict, "fdd_rule_not_found")
		return
	}
	if err != nil {
		slog.Default().Warn("fdd_evaluate_low_delta_t_failed", "site_id", input.SiteID, "error", err)
		writeFDDError(writer, http.StatusUnprocessableEntity, "fdd_evaluation_rejected")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(writer).Encode(result)
}

// handleEvaluateMeterImbalance diagnoses Site-level main-vs-submeter imbalance over [fromUtc, toUtc),
// defaulting to the trailing 24 hours ending at now when omitted.
func (handler *HTTPHandler) handleEvaluateMeterImbalance(writer http.ResponseWriter, request *http.Request, site identitycontext.SiteContext) {
	var input struct {
		TenantID string     `json:"tenantId"`
		SiteID   string     `json:"siteId"`
		FromUTC  *time.Time `json:"fromUtc"`
		ToUTC    *time.Time `json:"toUtc"`
	}
	if err := decodeStrictFDDJSON(request.Body, &input); err != nil {
		writeFDDError(writer, http.StatusBadRequest, "fdd_request_invalid")
		return
	}
	if input.TenantID != site.TenantID || input.SiteID != site.SiteID {
		writeFDDError(writer, http.StatusForbidden, "fdd_context_invalid")
		return
	}
	from, to, err := resolveMeterImbalanceWindow(handler.service.now().UTC(), input.FromUTC, input.ToUTC)
	if err != nil {
		writeFDDError(writer, http.StatusBadRequest, "fdd_request_invalid")
		return
	}
	result, err := handler.service.EvaluateMeterImbalance(request.Context(), MeterImbalanceRequest{
		TenantID: input.TenantID,
		SiteID:   input.SiteID,
		From:     from,
		To:       to,
	})
	if err != nil {
		slog.Default().Warn("fdd_evaluate_meter_imbalance_failed", "site_id", input.SiteID, "error", err)
		writeFDDError(writer, http.StatusUnprocessableEntity, "fdd_evaluation_rejected")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(writer).Encode(result)
}

func (handler *HTTPHandler) handleEvaluateBypassMixing(writer http.ResponseWriter, request *http.Request, site identitycontext.SiteContext) {
	var input struct {
		TenantID string `json:"tenantId"`
		SiteID   string `json:"siteId"`
		AssetID  string `json:"assetId,omitempty"`
	}
	if err := decodeStrictFDDJSON(request.Body, &input); err != nil {
		writeFDDError(writer, http.StatusBadRequest, "fdd_request_invalid")
		return
	}
	if input.TenantID != site.TenantID || input.SiteID != site.SiteID {
		writeFDDError(writer, http.StatusForbidden, "fdd_context_invalid")
		return
	}
	result, err := handler.service.EvaluateBypassMixing(request.Context(), BypassMixingRequest{
		TenantID: input.TenantID,
		SiteID:   input.SiteID,
		AssetID:  input.AssetID,
		At:       handler.service.now().UTC(),
	})
	if err != nil {
		slog.Default().Warn("fdd_evaluate_bypass_mixing_failed", "site_id", input.SiteID, "error", err)
		writeFDDError(writer, http.StatusUnprocessableEntity, "fdd_evaluation_rejected")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(writer).Encode(result)
}

func (handler *HTTPHandler) handleCurrentRule(writer http.ResponseWriter, request *http.Request) {
	siteID := request.PathValue("siteId")
	rule, err := handler.service.CurrentRule(request.Context(), tenantFrom(request.Context()), siteID)
	if errors.Is(err, ErrRuleNotFound) {
		writeFDDError(writer, http.StatusNotFound, "fdd_rule_not_found")
		return
	}
	if err != nil {
		slog.Default().Warn("fdd_current_rule_failed", "site_id", siteID, "error", err)
		writeFDDError(writer, http.StatusBadGateway, "fdd_unavailable")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(rule)
}

func (handler *HTTPHandler) handleListFindings(writer http.ResponseWriter, request *http.Request) {
	query := request.URL.Query()
	for key, values := range query {
		if len(values) != 1 {
			writeFDDError(writer, http.StatusBadRequest, "fdd_filter_invalid")
			return
		}
		switch key {
		case "limit", "alarmId", "workOrderId":
		default:
			writeFDDError(writer, http.StatusBadRequest, "fdd_filter_invalid")
			return
		}
	}
	filter := FindingFilter{AlarmID: query.Get("alarmId"), WorkOrderID: query.Get("workOrderId"), Limit: 50}
	if raw := query.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 || parsed > 200 {
			writeFDDError(writer, http.StatusBadRequest, "fdd_limit_invalid")
			return
		}
		filter.Limit = parsed
	}
	siteID := request.PathValue("siteId")
	findings, err := handler.service.ListFindings(request.Context(), tenantFrom(request.Context()), siteID, filter)
	if err != nil {
		slog.Default().Warn("fdd_list_findings_failed", "site_id", siteID, "error", err)
		writeFDDError(writer, http.StatusBadGateway, "fdd_unavailable")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(struct {
		Items any `json:"items"`
	}{Items: findings})
}

func (handler *HTTPHandler) handleLinkFinding(writer http.ResponseWriter, request *http.Request) {
	var input struct {
		AlarmID     string `json:"alarmId"`
		WorkOrderID string `json:"workOrderId"`
	}
	if err := decodeStrictFDDJSON(request.Body, &input); err != nil {
		writeFDDError(writer, http.StatusBadRequest, "fdd_link_invalid")
		return
	}
	finding, err := handler.service.LinkFinding(request.Context(), tenantFrom(request.Context()), request.PathValue("siteId"), request.PathValue("findingId"), input.AlarmID, input.WorkOrderID)
	if errors.Is(err, ErrFindingNotFound) {
		writeFDDError(writer, http.StatusNotFound, "fdd_finding_not_found")
		return
	}
	if err != nil {
		writeFDDError(writer, http.StatusUnprocessableEntity, "fdd_link_rejected")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(finding)
}

func (handler *HTTPHandler) handleInspectCommissioning(writer http.ResponseWriter, request *http.Request, site identitycontext.SiteContext) {
	if request.PathValue("siteId") != site.SiteID {
		writeFDDError(writer, http.StatusForbidden, "fdd_context_invalid")
		return
	}
	var input struct {
		FromUTC *time.Time `json:"fromUtc"`
		ToUTC   *time.Time `json:"toUtc"`
	}
	if request.Body != nil {
		raw, err := io.ReadAll(io.LimitReader(request.Body, maxFDDRequestBytes+1))
		if err != nil || int64(len(raw)) > maxFDDRequestBytes {
			writeFDDError(writer, http.StatusBadRequest, "commissioning_request_invalid")
			return
		}
		if len(bytes.TrimSpace(raw)) > 0 {
			if err = decodeStrictFDDJSON(bytes.NewReader(raw), &input); err != nil {
				writeFDDError(writer, http.StatusBadRequest, "commissioning_request_invalid")
				return
			}
		}
	}
	var from, to time.Time
	if input.FromUTC != nil {
		from = input.FromUTC.UTC()
	}
	if input.ToUTC != nil {
		to = input.ToUTC.UTC()
	}
	createdBy := ""
	if uuidPattern.MatchString(site.Subject) {
		createdBy = site.Subject
	}
	inspection, err := handler.service.InspectCommissioning(request.Context(), CommissioningRequest{
		TenantID: site.TenantID, SiteID: site.SiteID, From: from, To: to, CreatedBy: createdBy,
	})
	if err != nil {
		slog.Default().Warn("commissioning_inspect_failed", "site_id", site.SiteID, "error", err)
		writeFDDError(writer, http.StatusUnprocessableEntity, "commissioning_inspection_rejected")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(writer).Encode(inspection)
}

func (handler *HTTPHandler) handleLatestCommissioning(writer http.ResponseWriter, request *http.Request, site identitycontext.SiteContext) {
	if request.PathValue("siteId") != site.SiteID {
		writeFDDError(writer, http.StatusForbidden, "fdd_context_invalid")
		return
	}
	inspection, err := handler.service.LatestCommissioning(request.Context(), site.TenantID, site.SiteID)
	if errors.Is(err, ErrCommissioningInspectionNotFound) {
		writeFDDError(writer, http.StatusNotFound, "commissioning_inspection_not_found")
		return
	}
	if err != nil {
		slog.Default().Warn("commissioning_latest_failed", "site_id", site.SiteID, "error", err)
		writeFDDError(writer, http.StatusBadGateway, "fdd_unavailable")
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(writer).Encode(inspection)
}

func decodeStrictFDDJSON(body io.Reader, target any) error {
	raw, err := io.ReadAll(io.LimitReader(body, maxFDDRequestBytes+1))
	if err != nil || len(raw) == 0 || int64(len(raw)) > maxFDDRequestBytes {
		return errors.New("FDD request body is invalid")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err = decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("FDD request contains trailing JSON")
	}
	return nil
}

func writeFDDError(writer http.ResponseWriter, status int, code string) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(map[string]any{"code": code, "status": status})
}
