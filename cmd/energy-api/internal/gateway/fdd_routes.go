package gateway

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/ownershipregistry"
	"github.com/quanlaihe/hvac-web/libs/workordermodel"
)

type fddLinkRequest struct {
	AlarmID     string `json:"alarmId"`
	WorkOrderID string `json:"workOrderId"`
}

// An operator's low-delta-T evaluation names the loop; FDD's rule in effect says the rest.
type fddLowDeltaTEvaluationRequest struct {
	AssetID  string `json:"assetId"`
	DeviceID string `json:"deviceId"`
}

type fddLowDeltaTEvaluationUpstream struct {
	TenantID string `json:"tenantId"`
	SiteID   string `json:"siteId"`
	AssetID  string `json:"assetId"`
	DeviceID string `json:"deviceId"`
}

type fddBypassMixingEvaluationRequest struct {
	AssetID string `json:"assetId,omitempty"`
}

type fddBypassMixingEvaluationUpstream struct {
	TenantID string `json:"tenantId"`
	SiteID   string `json:"siteId"`
	AssetID  string `json:"assetId,omitempty"`
}

func matchPublicFDDRoute(method, path string) (publicIntelligenceRoute, bool, bool) {
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/fdd/findings", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "fdd", method: http.MethodGet, publicPath: "/api/v1/sites/{siteId}/fdd/findings"}, method == http.MethodGet, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/fdd/rules/low-delta-t", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "fdd-rule", method: http.MethodGet, publicPath: "/api/v1/sites/{siteId}/fdd/rules/low-delta-t"}, method == http.MethodGet, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/fdd/evaluate/low-delta-t", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "fdd-evaluate", method: http.MethodPost, publicPath: "/api/v1/sites/{siteId}/fdd/evaluate/low-delta-t"}, method == http.MethodPost, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/fdd/evaluate/bypass-mixing", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "fdd-evaluate-bypass-mixing", method: http.MethodPost, publicPath: "/api/v1/sites/{siteId}/fdd/evaluate/bypass-mixing"}, method == http.MethodPost, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/commissioning/inspect", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "commissioning-inspect", method: http.MethodPost, publicPath: "/api/v1/sites/{siteId}/commissioning/inspect"}, method == http.MethodPost, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/commissioning/latest", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, target: "commissioning-latest", method: http.MethodGet, publicPath: "/api/v1/sites/{siteId}/commissioning/latest"}, method == http.MethodGet, true
	}
	if siteID, findingID, ok := matchFDDLinkPath(path); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerFDD, siteID: siteID, findingID: findingID, target: "fdd-link", method: http.MethodPatch, publicPath: "/api/v1/sites/{siteId}/fdd/findings/{findingId}/links"}, method == http.MethodPatch, true
	}
	return publicIntelligenceRoute{}, false, false
}

func matchFDDLinkPath(path string) (string, string, bool) {
	remainder, ok := strings.CutPrefix(path, "/api/v1/sites/")
	if !ok || strings.HasSuffix(remainder, "/") {
		return "", "", false
	}
	segments := strings.Split(remainder, "/")
	if len(segments) != 5 || segments[1] != "fdd" || segments[2] != "findings" || segments[4] != "links" {
		return "", "", false
	}
	siteID, err := url.PathUnescape(segments[0])
	if err != nil || !isLowerUUIDv7(siteID) {
		return "", "", false
	}
	findingID, err := url.PathUnescape(segments[3])
	if err != nil || !isLowerUUIDv7(findingID) {
		return "", "", false
	}
	return siteID, findingID, true
}

func dispatchFDDRoute(h *handler, writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	switch route.target {
	case "fdd-evaluate":
		h.serveFDDEvaluation(writer, request, session, route)
	case "fdd-evaluate-bypass-mixing":
		h.serveFDDBypassMixingEvaluation(writer, request, session, route)
	case "commissioning-inspect":
		h.serveCommissioningInspect(writer, request, session, route)
	case "commissioning-latest":
		h.serveCommissioningLatest(writer, request, session, route)
	case "fdd-link":
		h.serveFDDLink(writer, request, session, route)
	default:
		h.serveFDDRead(writer, request, session, route)
	}
}

func (h *handler) authorizeFDDSite(writer http.ResponseWriter, request *http.Request, session bffSession, siteID, notFoundMsg string) bool {
	if !isLowerUUIDv7(siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", notFoundMsg, false, nil)
		return false
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return false
	}
	if _, allowed := allowedSites[siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", notFoundMsg, false, nil)
		return false
	}
	return true
}

// serveFDDRead reads a Site's FDD findings, or the low-delta-T rule in effect, on site.read.
func (h *handler) serveFDDRead(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.fddBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !h.authorizeFDDSite(writer, request, session, route.siteID, "The requested FDD resource was not found.") {
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/fdd/findings"
	if route.target == "fdd-rule" {
		internalPath = "/v1/sites/" + url.PathEscape(route.siteID) + "/fdd/rules/low-delta-t"
	} else if rawQuery := strings.TrimSpace(request.URL.RawQuery); rawQuery != "" {
		internalPath += "?" + rawQuery
	}
	raw, status, err := h.executeOwner(request, session, fddOwner, h.intelligence.fddBaseURL, route.siteID, fddReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

func (h *handler) serveFDDLink(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.fddBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.findingID) || !h.authorizeFDDSite(writer, request, session, route.siteID, "The requested FDD finding was not found.") {
		if !isLowerUUIDv7(route.findingID) {
			writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested FDD finding was not found.", false, nil)
		}
		return
	}
	raw, err := readBoundedBody(request.Body, maximumIntelligenceRequestBytes)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_LINK_REQUEST_INVALID", "FDD link request invalid", "The FDD link request is too large or unreadable.", false, nil)
		return
	}
	var input fddLinkRequest
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&input) != nil || ensureIntelligenceJSONEOF(decoder) != nil || input.AlarmID == "" || input.WorkOrderID == "" {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_LINK_REQUEST_INVALID", "FDD link request invalid", "The FDD link request must identify both the Alarm and its Work Order.", false, nil)
		return
	}
	if !isLowerUUIDv7(input.AlarmID) || !isLowerUUIDv7(input.WorkOrderID) {
		writeProblem(writer, request, http.StatusUnprocessableEntity, "FDD_LINK_SOURCE_INVALID", "FDD link source invalid", "The Alarm and Work Order sources must be valid identities.", false, nil)
		return
	}
	scope, failure := h.resolveAlarmScope(request, session, input.AlarmID)
	if failure != nil {
		if failure.status == http.StatusForbidden || failure.status == http.StatusNotFound {
			writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The Alarm source was not found.", false, nil)
			return
		}
		writeProblem(writer, request, http.StatusServiceUnavailable, "FDD_LINK_SOURCE_UNAVAILABLE", "FDD link source unavailable", "The Alarm owner could not resolve the source.", true, nil)
		return
	}
	if scope.TenantID != session.TenantID || scope.SiteID != route.siteID {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The Alarm source was not found.", false, nil)
		return
	}
	if failure := h.validateFDDWorkOrder(request, session, route.siteID, input.WorkOrderID, input.AlarmID); failure != nil {
		if failure.status == http.StatusForbidden || failure.status == http.StatusNotFound {
			writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The Work Order source was not found for this Alarm.", false, nil)
			return
		}
		writeProblem(writer, request, http.StatusServiceUnavailable, "FDD_LINK_SOURCE_UNAVAILABLE", "FDD link source unavailable", "The Work Order owner could not resolve the source.", true, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/fdd/findings/" + url.PathEscape(route.findingID) + "/links"
	responseBody, status, callErr := h.executeOwner(request, session, fddOwner, h.intelligence.fddBaseURL, route.siteID, fddWriteAction, http.MethodPatch, internalPath, raw)
	h.writeIntelligenceResult(writer, request, responseBody, status, callErr)
}

func (h *handler) validateFDDWorkOrder(request *http.Request, session bffSession, siteID, workOrderID, alarmID string) *workOrderFailure {
	if h.workOrder == nil || h.workOrder.operations == nil {
		failure := workOrderUnavailable("The Work Order read service is not configured.")
		return &failure
	}
	route := publicWorkOrderRoute{
		kind: publicWorkOrderDetail, template: "/api/v1/sites/{siteId}/work-orders/{workOrderId}",
		siteID: siteID, workOrderID: workOrderID, action: workordermodel.ActionRead,
	}
	decision, failure := h.authorizeWorkOrder(request, session, route, nil, nil)
	if failure != nil {
		return failure
	}
	site, err := h.resolveAuthoritativeSiteForDomain(request, session, siteID)
	if err != nil || site.TenantID != session.TenantID {
		unavailable := workOrderUnavailable("The authoritative Tenant scope for this Site could not be resolved.")
		return &unavailable
	}
	readContext, failure := h.signWorkOrderReadContext(session, route, decision, site.TenantID, h.identity.config.ExecutingWorkloadSPIFFE)
	if failure != nil {
		return failure
	}
	body, status, failure := h.executeWorkOrderRead(request, route, readContext)
	if failure != nil {
		return failure
	}
	if status == http.StatusNotFound || status == http.StatusForbidden {
		denied := workOrderDenied()
		return &denied
	}
	if status != http.StatusOK {
		unavailable := workOrderUnavailable("Work Order Service could not resolve the requested source.")
		return &unavailable
	}
	var workOrder workordermodel.WorkOrder
	if decodeStrictWorkOrderJSON(body, &workOrder) != nil || workOrder.Validate() != nil || workOrder.TenantID != session.TenantID || workOrder.SiteID != siteID || workOrder.WorkOrderID != workOrderID {
		unavailable := workOrderUnavailable("Work Order Service returned an invalid source projection.")
		return &unavailable
	}
	if workOrderOriginatesFromAlarm(workOrder, alarmID) {
		return nil
	}
	denied := workOrderDenied()
	return &denied
}

func workOrderOriginatesFromAlarm(workOrder workordermodel.WorkOrder, alarmID string) bool {
	for _, reference := range workOrder.SourceReferences {
		if reference.Domain == workordermodel.SourceAlarm && reference.Relationship == workordermodel.RelationshipOrigin && reference.ResourceID == alarmID {
			return true
		}
	}
	return false
}

func (h *handler) prepareFDDEvaluation(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute, target any, allowEmpty bool) bool {
	if !isLowerUUIDv7(route.siteID) || h.intelligence.fddBaseURL == "" {
		writeProblem(writer, request, http.StatusServiceUnavailable, "FDD_EVALUATION_UNAVAILABLE", "FDD evaluation unavailable", "The production FDD evaluation path is not configured.", true, nil)
		return false
	}
	if !h.authorizeFDDSite(writer, request, session, route.siteID, "The requested Site was not found.") {
		return false
	}
	if allowEmpty && request.Body == nil {
		return true
	}
	raw, err := readBoundedBody(request.Body, maximumIntelligenceRequestBytes)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_EVALUATION_REQUEST_INVALID", "FDD evaluation request invalid", "The FDD evaluation request is too large or unreadable.", false, nil)
		return false
	}
	if allowEmpty && len(bytes.TrimSpace(raw)) == 0 {
		return true
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || ensureIntelligenceJSONEOF(decoder) != nil {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_EVALUATION_REQUEST_INVALID", "FDD evaluation request invalid", "The FDD evaluation request body is invalid.", false, nil)
		return false
	}
	return true
}

func (h *handler) forwardFDDEvaluation(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute, internalPath string, payload any) {
	upstreamBody, err := json.Marshal(payload)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_EVALUATION_REQUEST_INVALID", "FDD evaluation request invalid", "The FDD evaluation request could not be encoded.", false, nil)
		return
	}
	responseBody, status, callErr := h.executeOwner(request, session, fddOwner, h.intelligence.fddBaseURL, route.siteID, fddWriteAction, http.MethodPost, internalPath, upstreamBody)
	h.writeIntelligenceResult(writer, request, responseBody, status, callErr)
}

func (h *handler) serveFDDEvaluation(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	var input fddLowDeltaTEvaluationRequest
	if !h.prepareFDDEvaluation(writer, request, session, route, &input, false) {
		return
	}
	// FDD reads the loop evidence itself (ADR 0020); the Gateway only decides the Site.
	h.forwardFDDEvaluation(writer, request, session, route, "/v1/fdd/evaluate/low-delta-t", fddLowDeltaTEvaluationUpstream{TenantID: session.TenantID, SiteID: route.siteID, AssetID: input.AssetID, DeviceID: input.DeviceID})
}

func (h *handler) serveFDDBypassMixingEvaluation(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	var input fddBypassMixingEvaluationRequest
	if !h.prepareFDDEvaluation(writer, request, session, route, &input, true) {
		return
	}
	if input.AssetID != "" && !isLowerUUIDv7(input.AssetID) {
		writeProblem(writer, request, http.StatusBadRequest, "FDD_EVALUATION_REQUEST_INVALID", "FDD evaluation request invalid", "The optional assetId must be a valid identity.", false, nil)
		return
	}
	h.forwardFDDEvaluation(writer, request, session, route, "/v1/fdd/evaluate/bypass-mixing", fddBypassMixingEvaluationUpstream{TenantID: session.TenantID, SiteID: route.siteID, AssetID: input.AssetID})
}

type commissioningInspectRequest struct {
	FromUTC string `json:"fromUtc,omitempty"`
	ToUTC   string `json:"toUtc,omitempty"`
}

func (h *handler) serveCommissioningInspect(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	var input commissioningInspectRequest
	if !h.prepareFDDEvaluation(writer, request, session, route, &input, true) {
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/commissioning/inspect"
	h.forwardFDDEvaluation(writer, request, session, route, internalPath, input)
}

func (h *handler) serveCommissioningLatest(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.fddBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !h.authorizeFDDSite(writer, request, session, route.siteID, "The requested commissioning inspection was not found.") {
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/commissioning/latest"
	raw, status, err := h.executeOwner(request, session, fddOwner, h.intelligence.fddBaseURL, route.siteID, fddReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}
