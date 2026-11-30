package commandservice

import (
	"context"
	"net/http"

	"github.com/quanlaihe/hvac-web/libs/commandmodel"
)

type OpenCommandLister interface {
	ListOpen(ctx context.Context, tenantID, siteID string, limit int) ([]commandmodel.CommandIntent, error)
}

func (a *ControlAuthority) ListOperatorCommands(ctx context.Context, operator OperatorIdentity, siteID string, limit int) ([]CommandView, error) {
	return a.ListOperatorCommandsFiltered(ctx, operator, siteID, limit, false)
}

func (a *ControlAuthority) ListOperatorCommandsFiltered(ctx context.Context, operator OperatorIdentity, siteID string, limit int, openOnly bool) ([]CommandView, error) {
	if a.iam == nil {
		return nil, unavailableControlError("IAM authorization is not configured.")
	}
	if !commandmodel.IsUUIDv7(siteID) || limit < 1 || limit > MaximumListedCommands {
		return nil, &ControlError{
			HTTPStatus: http.StatusBadRequest, Code: "COMMAND_LIST_REQUEST_INVALID",
			Title: "Command list request invalid", Detail: "siteId must be a Site UUID and limit must be between 1 and 100.",
		}
	}
	decision, err := a.iam.AuthorizeRegistry(ctx, operator, ActionSiteRead)
	if err != nil {
		return nil, err
	}
	if !decision.Allowed || !containsString(decision.AllowedSiteIDs, siteID) {
		return nil, notFoundControlError("The requested Site was not found.")
	}
	var intents []commandmodel.CommandIntent
	if openOnly {
		openLister, ok := a.store.(OpenCommandLister)
		if !ok {
			return nil, unavailableControlError("Command store does not support open-only command listing.")
		}
		intents, err = openLister.ListOpen(ctx, operator.TenantID, siteID, limit)
	} else {
		intents, err = a.store.List(ctx, operator.TenantID, siteID, limit)
	}
	if err != nil {
		return nil, controlErrorFromStore(err, "Command Service could not list Site Commands.")
	}
	views := make([]CommandView, 0, len(intents))
	for _, intent := range intents {
		views = append(views, commandView(intent))
	}
	return views, nil
}
