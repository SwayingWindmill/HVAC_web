package gateway

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func (h *handler) listCommands(writer http.ResponseWriter, request *http.Request) {
	session, ok := h.commandSession(writer, request, false)
	if !ok {
		return
	}
	query := request.URL.Query()
	siteID := query.Get("siteId")
	limit := defaultListedCommands
	if raw := query.Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > maximumListedCommands {
			writeProblem(writer, request, http.StatusBadRequest, "COMMAND_LIST_REQUEST_INVALID", "Command list request invalid", "limit must be between 1 and 100.", false, nil)
			return
		}
		limit = parsed
	}
	if !isLowerUUIDv7(siteID) {
		writeProblem(writer, request, http.StatusBadRequest, "COMMAND_LIST_REQUEST_INVALID", "Command list request invalid", "siteId must be a Site UUID.", false, nil)
		return
	}
	openOnly := false
	if rawOpenOnly := strings.TrimSpace(query.Get("openOnly")); rawOpenOnly != "" {
		switch rawOpenOnly {
		case "true":
			openOnly = true
		case "false":
			openOnly = false
		default:
			writeProblem(writer, request, http.StatusBadRequest, "COMMAND_LIST_REQUEST_INVALID", "Command list request invalid", "openOnly must be true or false.", false, nil)
			return
		}
	}
	values := url.Values{"siteId": {siteID}, "limit": {strconv.Itoa(limit)}}
	if openOnly {
		values.Set("openOnly", "true")
	}
	target := internalOperatorCommandsPath + "?" + values.Encode()
	status, rawBody, failure := h.callOperatorCommandBackend(
		request, session, http.MethodGet, target, nil, nil, h.command.maxResponseBytes*int64(limit),
	)
	if failure != nil {
		h.writeCommandFailure(writer, request, *failure)
		return
	}
	if status != http.StatusOK {
		h.writeOperatorProblem(writer, request, status, rawBody, "")
		return
	}
	var page struct {
		Data []commandView `json:"data"`
	}
	decoder := json.NewDecoder(bytes.NewReader(rawBody))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&page) != nil || ensureCommandJSONEOF(decoder) != nil || page.Data == nil || len(page.Data) > limit {
		h.writeCommandFailure(writer, request, commandUnavailable("Command Service returned an invalid Command list."))
		return
	}
	for _, view := range page.Data {
		if !validCommandView(view) || view.TenantID != session.TenantID || view.SiteID != siteID {
			h.writeCommandFailure(writer, request, commandUnavailable("Command Service returned an invalid Command projection."))
			return
		}
	}
	writer.Header().Set("Cache-Control", "private, no-store")
	writeJSON(writer, http.StatusOK, struct {
		Data []commandView `json:"data"`
	}{Data: page.Data})
}
