package gateway

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/quanlaihe/hvac-web/libs/ownershipregistry"
)

func matchOptimizationCanaryBindingPath(path string) (string, string, bool) {
	remainder, ok := strings.CutPrefix(path, "/api/v1/sites/")
	if !ok || strings.HasSuffix(remainder, "/") {
		return "", "", false
	}
	segments := strings.Split(remainder, "/")
	if len(segments) != 4 || segments[1] != "optimization" || segments[2] != "canary-bindings" {
		return "", "", false
	}
	siteID, err := url.PathUnescape(segments[0])
	if err != nil || siteID == "" {
		return "", "", false
	}
	loopKey, err := url.PathUnescape(segments[3])
	if err != nil || strings.TrimSpace(loopKey) == "" {
		return "", "", false
	}
	return siteID, loopKey, true
}

func matchOptimizationPublicRoute(method, path string) (publicIntelligenceRoute, bool, bool) {
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/optimization/demand-shaving/latest", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerOptimization, siteID: siteID, target: "optimization-demand-latest", method: http.MethodGet, publicPath: "/api/v1/sites/{siteId}/optimization/demand-shaving/latest"}, method == http.MethodGet, true
	}
	if siteID, ok := matchSinglePathParameter(path, "/api/v1/sites/{siteId}/optimization/demand-shaving/evaluate", "{siteId}"); ok {
		return publicIntelligenceRoute{owner: ownershipregistry.OwnerOptimization, siteID: siteID, target: "optimization-demand-evaluate", method: http.MethodPost, publicPath: "/api/v1/sites/{siteId}/optimization/demand-shaving/evaluate"}, method == http.MethodPost, true
	}
	return publicIntelligenceRoute{}, false, false
}

func (h *handler) dispatchOptimizationRoute(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) bool {
	switch route.target {
	case "optimization-latest":
		h.serveLatestOptimizationRead(writer, request, session, route, "recommendations")
		return true
	case "optimization-preparation":
		h.serveLatestOptimizationRead(writer, request, session, route, "preparations")
		return true
	case "optimization-shadow":
		h.serveLatestOptimizationRead(writer, request, session, route, "shadow-evaluations")
		return true
	case "optimization-staging":
		h.serveLatestOptimizationRead(writer, request, session, route, "staging-recommendations")
		return true
	case "optimization-demand-latest":
		h.serveOptimizationDemandShavingLatest(writer, request, session, route)
		return true
	case "optimization-demand-evaluate":
		h.serveOptimizationDemandShavingEvaluate(writer, request, session, route)
		return true
	case "optimization-governance":
		h.serveOptimizationGovernanceSummaryRead(writer, request, session, route)
		return true
	case "optimization-canary-list":
		h.serveOptimizationCanaryList(writer, request, session, route)
		return true
	case "optimization-canary-upsert":
		h.serveOptimizationCanaryUpsert(writer, request, session, route)
		return true
	case "optimization-canary-delete":
		h.serveOptimizationCanaryDelete(writer, request, session, route)
		return true
	case "optimization-negative-samples":
		h.serveOptimizationNegativeSamplesRead(writer, request, session, route)
		return true
	default:
		return false
	}
}

// serveLatestOptimizationRead reads the Site's latest Optimization recommendation, or how its
// schedule's latest firing went, from the owner.
func (h *handler) serveLatestOptimizationRead(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute, resource string) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization result was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization result was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/" + resource + "/latest"
	raw, status, err := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

func (h *handler) serveOptimizationDemandShavingLatest(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization demand evaluation was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization demand evaluation was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/demand-shaving/latest"
	raw, status, err := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

func (h *handler) serveOptimizationDemandShavingEvaluate(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/demand-shaving/evaluate"
	raw, status, err := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationWriteAction, http.MethodPost, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

func (h *handler) serveOptimizationGovernanceSummaryRead(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization governance summary was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Optimization governance summary was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/governance-summary"
	if rawQuery := strings.TrimSpace(request.URL.RawQuery); rawQuery != "" {
		internalPath += "?" + rawQuery
	}
	raw, status, err := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

type optimizationCanaryUpsertPayload struct {
	ServingRef string `json:"servingRef"`
	Status     string `json:"status"`
}

func (h *handler) serveOptimizationCanaryList(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/canary-bindings"
	raw, status, err := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationReadAction, http.MethodGet, internalPath, nil)
	h.writeIntelligenceResult(writer, request, raw, status, err)
}

func (h *handler) serveOptimizationCanaryUpsert(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	if _, ok := h.authorizeSiteControlExitWrite(writer, request, session, route.siteID, "Schedule manage authorization is required to manage optimization canary routing."); !ok {
		return
	}
	raw, err := readBoundedBody(request.Body, maximumIntelligenceRequestBytes)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_CANARY_REQUEST_INVALID", "Canary binding request invalid", "The canary binding request is too large or unreadable.", false, nil)
		return
	}
	var payload optimizationCanaryUpsertPayload
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&payload) != nil || ensureIntelligenceJSONEOF(decoder) != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_CANARY_REQUEST_INVALID", "Canary binding request invalid", "The canary binding request payload is invalid.", false, nil)
		return
	}
	upstreamBody, err := json.Marshal(payload)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_CANARY_REQUEST_INVALID", "Canary binding request invalid", "The canary binding request could not be encoded.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/canary-bindings/" + url.PathEscape(route.loopKey)
	respRaw, status, callErr := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationWriteAction, http.MethodPut, internalPath, upstreamBody)
	if callErr == nil && status == http.StatusUnprocessableEntity {
		writeProblem(writer, request, http.StatusUnprocessableEntity, "OPTIMIZATION_SOLVER_HOST_NOT_ALLOWED", "Solver host not allowed", "External solver host is not in the configured allowlist.", false, nil)
		return
	}
	if callErr == nil && status == http.StatusBadRequest {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_CANARY_REQUEST_INVALID", "Canary binding request invalid", "The canary binding parameters or loop key are invalid.", false, nil)
		return
	}
	h.writeIntelligenceResult(writer, request, respRaw, status, callErr)
}

func (h *handler) serveOptimizationCanaryDelete(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	if _, ok := h.authorizeSiteControlExitWrite(writer, request, session, route.siteID, "Schedule manage authorization is required to manage optimization canary routing."); !ok {
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/canary-bindings/" + url.PathEscape(route.loopKey)
	respRaw, status, callErr := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationWriteAction, http.MethodDelete, internalPath, nil)
	if callErr == nil && status == http.StatusBadRequest {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_CANARY_REQUEST_INVALID", "Canary binding request invalid", "The canary binding loop key is invalid.", false, nil)
		return
	}
	h.writeIntelligenceResult(writer, request, respRaw, status, callErr)
}

func (h *handler) serveOptimizationNegativeSamplesRead(writer http.ResponseWriter, request *http.Request, session bffSession, route publicIntelligenceRoute) {
	if h.intelligence.optimizationBaseURL == "" {
		writeRouteWithoutOwner(writer, request)
		return
	}
	if !isLowerUUIDv7(route.siteID) {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[route.siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	internalPath := "/v1/sites/" + url.PathEscape(route.siteID) + "/optimization/negative-samples"
	if rawQuery := strings.TrimSpace(request.URL.RawQuery); rawQuery != "" {
		internalPath += "?" + rawQuery
	}
	respRaw, status, callErr := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, route.siteID, optimizationReadAction, http.MethodGet, internalPath, nil)
	if callErr == nil && status == http.StatusBadRequest {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_NEGATIVE_SAMPLES_QUERY_INVALID", "Negative samples query invalid", "The negative samples query parameters are invalid.", false, nil)
		return
	}
	h.writeIntelligenceResult(writer, request, respRaw, status, callErr)
}

func (h *handler) createOptimizationRun(writer http.ResponseWriter, request *http.Request, session bffSession) {
	if h.intelligence.optimizationBaseURL == "" {
		writeProblem(writer, request, http.StatusServiceUnavailable, "INTELLIGENCE_UNAVAILABLE", "Intelligence unavailable", "Optimization Service is not configured.", true, nil)
		return
	}
	raw, err := readBoundedBody(request.Body, maximumIntelligenceRequestBytes)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_REQUEST_INVALID", "Optimization request invalid", "The Optimization request is too large or unreadable.", false, nil)
		return
	}
	var body struct {
		SiteID string `json:"siteId"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || ensureIntelligenceJSONEOF(decoder) != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_REQUEST_INVALID", "Optimization request invalid", "The Optimization request body is invalid.", false, nil)
		return
	}
	siteID := body.SiteID
	if !isLowerUUIDv7(siteID) {
		writeProblem(writer, request, http.StatusUnprocessableEntity, "OPTIMIZATION_SCOPE_INVALID", "Optimization scope invalid", "A valid Site is required.", false, nil)
		return
	}
	allowedSites, ok := h.authorizeIntelligenceSitesWithWriter(writer, request, session)
	if !ok {
		return
	}
	if _, allowed := allowedSites[siteID]; !allowed {
		writeProblem(writer, request, http.StatusNotFound, "RESOURCE_NOT_FOUND", "Resource not found", "The requested Site was not found.", false, nil)
		return
	}
	upstreamBody, err := json.Marshal(body)
	if err != nil {
		writeProblem(writer, request, http.StatusBadRequest, "OPTIMIZATION_REQUEST_INVALID", "Optimization request invalid", "The Optimization request could not be encoded.", false, nil)
		return
	}
	responseBody, status, callErr := h.executeOwner(request, session, optimizationOwner, h.intelligence.optimizationBaseURL, siteID, optimizationWriteAction, http.MethodPost, "/v1/optimize", upstreamBody)
	h.writeIntelligenceResult(writer, request, responseBody, status, callErr)
}
