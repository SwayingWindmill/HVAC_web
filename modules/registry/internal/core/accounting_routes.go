package core

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/quanlaihe/hvac-web/libs/registryauth"
)

func matchAccountingRoute(method string, segments []string) (registryRoute, bool) {
	if len(segments) < 4 || segments[0] != "sites" || segments[2] != "accounting" {
		return registryRoute{}, false
	}
	siteID := segments[1]
	switch {
	case method == http.MethodPost && len(segments) == 4 && segments[3] == "recalculate":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/recalculate", resource: "accounting-recalculate", parentID: siteID, action: registryauth.ActionBillingManage, write: true}, true
	case method == http.MethodPost && len(segments) == 4 && segments[3] == "dirty-windows":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/dirty-windows", resource: "accounting-dirty-window", parentID: siteID, action: registryauth.ActionMeterBindingResolve, write: true}, true
	case method == http.MethodGet && len(segments) == 4 && segments[3] == "recalculate-jobs":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/recalculate-jobs", resource: "accounting-recalculate-jobs", parentID: siteID, action: registryauth.ActionSiteRead}, true
	case method == http.MethodGet && len(segments) == 4 && segments[3] == "holidays":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/holidays", resource: "accounting-holidays", parentID: siteID, action: registryauth.ActionSiteRead}, true
	case method == http.MethodPut && len(segments) == 5 && segments[3] == "holidays":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/holidays/{date}", resource: "accounting-holiday-upsert", parentID: siteID, id: segments[4], action: registryauth.ActionBillingManage, write: true}, true
	case method == http.MethodDelete && len(segments) == 5 && segments[3] == "holidays":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/holidays/{date}", resource: "accounting-holiday-delete", parentID: siteID, id: segments[4], action: registryauth.ActionBillingManage, write: true}, true
	case method == http.MethodGet && len(segments) == 4 && segments[3] == "meter-ratios":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/meter-ratios", resource: "accounting-meter-ratios", parentID: siteID, action: registryauth.ActionSiteRead}, true
	case method == http.MethodPost && len(segments) == 4 && segments[3] == "meter-ratios":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/meter-ratios", resource: "accounting-meter-ratio-create", parentID: siteID, action: registryauth.ActionBillingManage, write: true}, true
	case method == http.MethodPost && len(segments) == 6 && segments[3] == "meter-ratios" && segments[5] == "retire":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/meter-ratios/{versionId}/retire", resource: "accounting-meter-ratio-retire", parentID: siteID, id: segments[4], action: registryauth.ActionBillingManage, write: true}, true
	case method == http.MethodGet && len(segments) == 4 && segments[3] == "demand-policy":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/demand-policy", resource: "accounting-demand-policy", parentID: siteID, action: registryauth.ActionSiteRead}, true
	case method == http.MethodPut && len(segments) == 4 && segments[3] == "demand-policy":
		return registryRoute{template: RegistryPathPrefix + "sites/{siteId}/accounting/demand-policy", resource: "accounting-demand-policy-upsert", parentID: siteID, action: registryauth.ActionBillingManage, write: true}, true
	default:
		return registryRoute{}, false
	}
}

func (server *server) tryHandleAccountingRoute(
	writer http.ResponseWriter,
	request *http.Request,
	route registryRoute,
	claims registryauth.GrantClaims,
) (int, bool) {
	switch route.resource {
	case "accounting-recalculate-jobs":
		query := request.URL.Query()
		for name, values := range query {
			if name != "limit" || len(values) != 1 {
				writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_QUERY_INVALID", "The accounting recalculation jobs query is invalid.", false)
				return http.StatusBadRequest, true
			}
		}
		limit := 0
		if rawLimit := query.Get("limit"); rawLimit != "" {
			parsedLimit, err := strconv.Atoi(rawLimit)
			if err != nil || parsedLimit < 1 || parsedLimit > maxAccountingRecalcJobsLimit {
				writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_QUERY_INVALID", "The accounting recalculation jobs limit is invalid.", false)
				return http.StatusBadRequest, true
			}
			limit = parsedLimit
		}
		reader, ok := server.store.(AccountingRecalcStore)
		if !ok {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_UNAVAILABLE", "The Core Registry accounting recalculation store is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		list, err := reader.ListAccountingRecalcJobs(request.Context(), claims, route.parentID, limit)
		if err != nil {
			return server.writeStoreError(writer, request, err), true
		}
		writeJSON(writer, http.StatusOK, list)
		return http.StatusOK, true

	case "accounting-recalculate":
		if request.URL.RawQuery != "" {
			writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_MUTATION_INVALID", "Registry mutation routes do not accept query parameters.", false)
			return http.StatusBadRequest, true
		}
		if server.writer == nil {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		recalcWriter, ok := server.writer.(AccountingRecalcWriter)
		if !ok {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry accounting recalculation writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		var input AccountingRecalculateRequest
		if !decodeRegistryMutation(writer, request, &input) {
			return http.StatusBadRequest, true
		}
		input.SiteID = route.parentID
		input.ActorDisplayName = request.Header.Get("X-Actor-Display-Name")
		job, err := recalcWriter.RequestAccountingRecalculation(request.Context(), claims, input)
		if err != nil {
			if errors.Is(err, ErrMutationForbidden) {
				writeProblem(writer, request, http.StatusForbidden, "ACCOUNTING_RECALC_FORBIDDEN", "The authenticated Principal is not allowed to trigger accounting recalculation on this Site.", false)
				return http.StatusForbidden, true
			}
			return server.writeMutationError(writer, request, err), true
		}
		writeJSON(writer, http.StatusAccepted, job)
		return http.StatusAccepted, true

	case "accounting-dirty-window":
		if request.URL.RawQuery != "" {
			writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_MUTATION_INVALID", "Registry mutation routes do not accept query parameters.", false)
			return http.StatusBadRequest, true
		}
		if server.writer == nil {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		dirtyWriter, ok := server.writer.(InternalDirtyWindowWriter)
		if !ok {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry internal dirty-window writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		var input InternalDirtyWindowRequest
		if !decodeRegistryMutation(writer, request, &input) {
			return http.StatusBadRequest, true
		}
		if input.TenantID == "" {
			input.TenantID = claims.TenantID
		} else if input.TenantID != claims.TenantID {
			return server.writeMutationError(writer, request, ErrInvalidMutation), true
		}
		if input.SiteID == "" {
			input.SiteID = route.parentID
		} else if input.SiteID != route.parentID {
			return server.writeMutationError(writer, request, ErrInvalidMutation), true
		}
		if input.RequestedByDisplay == "" {
			input.RequestedByDisplay = request.Header.Get("X-Actor-Display-Name")
		}
		job, err := dirtyWriter.EnqueueInternalDirtyWindow(request.Context(), claims, input)
		if err != nil {
			if errors.Is(err, ErrMutationForbidden) {
				writeProblem(writer, request, http.StatusForbidden, "ACCOUNTING_RECALC_FORBIDDEN", "The authenticated Principal is not allowed to enqueue accounting dirty windows on this Site.", false)
				return http.StatusForbidden, true
			}
			return server.writeMutationError(writer, request, err), true
		}
		writeJSON(writer, http.StatusAccepted, job)
		return http.StatusAccepted, true

	case "accounting-demand-policy":
		if len(request.URL.Query()) != 0 {
			writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_QUERY_INVALID", "The Site demand policy query does not accept parameters.", false)
			return http.StatusBadRequest, true
		}
		reader, ok := server.store.(DemandPolicyStore)
		if !ok {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_UNAVAILABLE", "The Core Registry demand policy store is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		policy, err := reader.GetSiteDemandPolicy(request.Context(), claims, route.parentID)
		if err != nil {
			return server.writeStoreError(writer, request, err), true
		}
		writeJSON(writer, http.StatusOK, policy)
		return http.StatusOK, true

	case "accounting-demand-policy-upsert":
		if request.URL.RawQuery != "" {
			writeProblem(writer, request, http.StatusBadRequest, "REGISTRY_MUTATION_INVALID", "Registry mutation routes do not accept query parameters.", false)
			return http.StatusBadRequest, true
		}
		if server.writer == nil {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		policyWriter, ok := server.writer.(DemandPolicyStore)
		if !ok {
			writeProblem(writer, request, http.StatusServiceUnavailable, "REGISTRY_WRITER_UNAVAILABLE", "The Registry demand policy writer is not configured.", true)
			return http.StatusServiceUnavailable, true
		}
		var input SiteDemandPolicyMutation
		if !decodeRegistryMutation(writer, request, &input) {
			return http.StatusBadRequest, true
		}
		if input.SiteID == "" {
			input.SiteID = route.parentID
		} else if input.SiteID != route.parentID {
			return server.writeAccountingConfigError(writer, request, ErrInvalidMutation), true
		}
		input.ActorDisplayName = request.Header.Get("X-Actor-Display-Name")
		saved, replayed, err := policyWriter.UpsertSiteDemandPolicy(request.Context(), claims, input)
		if err != nil {
			return server.writeAccountingConfigError(writer, request, err), true
		}
		if replayed {
			writer.Header().Set("X-Idempotent-Replay", "true")
		}
		writeJSON(writer, http.StatusOK, saved)
		return http.StatusOK, true

	default:
		return server.tryHandleAccountingConfigRoute(writer, request, route, claims)
	}
}
