package gateway

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/quanlaihe/hvac-web/modules/iam/pkg/iamserver"
)

const (
	publicTenantDefaultSitePath = "/api/v1/iam/tenant/default-site"
	iamTenantDefaultSiteAction  = "IAM_TENANT_DEFAULT_SITE_UPDATED"
)

type nullableUUIDv7 struct {
	Present bool
	Value   *string
}

func (v *nullableUUIDv7) UnmarshalJSON(data []byte) error {
	v.Present = true
	if strings.TrimSpace(string(data)) == "null" {
		v.Value = nil
		return nil
	}
	var text string
	if err := json.Unmarshal(data, &text); err != nil {
		return err
	}
	v.Value = &text
	return nil
}

func (h *handler) dispatchIAMAdmin(writer http.ResponseWriter, request *http.Request) bool {
	switch {
	case request.URL.Path == publicMembersPath || strings.HasPrefix(request.URL.Path, publicMembersPrefix):
		h.UserAdmin(writer, request)
		return true
	case request.URL.Path == publicTenantDefaultSitePath:
		h.TenantDefaultSite(writer, request)
		return true
	default:
		return false
	}
}

// TenantDefaultSite updates or clears the active Tenant's default landing Site.
func (h *handler) TenantDefaultSite(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPut {
		writeMethodNotAllowedFor(writer, request, http.MethodPut)
		return
	}
	session, failure := h.identitySession(request)
	if failure != nil {
		writeIdentityFailure(writer, request, *failure)
		return
	}
	if failure := h.identity.validateStateChange(request, session, request.Header.Get("X-CSRF-Token")); failure != nil {
		writeIdentityFailure(writer, request, *failure)
		return
	}
	if !hasOperationsJSONContentType(request) {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeRejected, map[string]any{"reasonCode": "CONTENT_TYPE_UNSUPPORTED"})
		writeProblem(writer, request, http.StatusUnsupportedMediaType, "CONTENT_TYPE_UNSUPPORTED", "Content type unsupported", "Tenant default site updates require application/json.", false, nil)
		return
	}
	if request.Body == nil {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeRejected, map[string]any{"reasonCode": "USER_ADMIN_REQUEST_INVALID"})
		writeIdentityFailure(writer, request, identityFailure{400, "USER_ADMIN_REQUEST_INVALID", "Request invalid", "The request body is invalid.", false})
		return
	}
	var input struct {
		SiteID nullableUUIDv7 `json:"siteId"`
	}
	if !decodeUserAdminBody(writer, request, &input) {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeRejected, map[string]any{"reasonCode": "USER_ADMIN_REQUEST_INVALID"})
		return
	}
	if !input.SiteID.Present {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeRejected, map[string]any{"reasonCode": "USER_ADMIN_REQUEST_INVALID"})
		writeIdentityFailure(writer, request, identityFailure{400, "USER_ADMIN_REQUEST_INVALID", "Request invalid", "The request must include siteId.", false})
		return
	}
	var siteID string
	if input.SiteID.Value != nil {
		siteID = strings.TrimSpace(*input.SiteID.Value)
		if !isLowerUUIDv7(siteID) {
			h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeRejected, map[string]any{"reasonCode": "USER_ADMIN_REQUEST_INVALID"})
			writeIdentityFailure(writer, request, identityFailure{400, "USER_ADMIN_REQUEST_INVALID", "Site invalid", "The selected site identifier is not valid.", false})
			return
		}
	}
	payload, err := json.Marshal(iamserver.AdminMutationRequest{
		Operation: "tenant.default-site.set",
		SiteID:    siteID,
	})
	if err != nil {
		writeIdentityFailure(writer, request, identityFailure{500, "INTERNAL_ERROR", "Internal error", "The request could not be encoded.", true})
		return
	}
	status, reply, failure := h.identity.forwardIAMAdmin(request.Context(), session, internalIAMAdminMutationPath, payload)
	if failure != nil {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeForStatus(failure.status), map[string]any{"reasonCode": failure.code})
		writeIdentityFailure(writer, request, *failure)
		return
	}
	if status != http.StatusOK {
		publicStatus, code := writeTenantDefaultSiteIAMProblem(writer, request, status, reply)
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeForStatus(publicStatus), map[string]any{"reasonCode": code})
		return
	}
	principal, failure := h.identity.fetchPrincipal(request.Context(), session)
	if failure != nil {
		h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeForStatus(failure.status), map[string]any{"reasonCode": failure.code})
		writeIdentityFailure(writer, request, *failure)
		return
	}
	h.emitIAMAdminAudit(request, session, session.TenantID, "组织默认站点", iamTenantDefaultSiteAction, auditOutcomeSucceeded, map[string]any{"configured": siteID != ""})
	writeJSON(writer, http.StatusOK, h.publicPrincipalResponse(session, principal))
}

func writeTenantDefaultSiteIAMProblem(writer http.ResponseWriter, request *http.Request, status int, reply []byte) (int, string) {
	var problem struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(reply, &problem)
	if problem.Code == "IAM_ADMIN_RESOURCE_NOT_FOUND" {
		writeIdentityFailure(writer, request, identityFailure{404, problem.Code, "Site not found", "The selected Site was not found in the active Tenant.", false})
		return http.StatusNotFound, problem.Code
	}
	return writeIAMProblem(writer, request, status, reply)
}
