// The Work Order owner behind the Gateway, as the web calls it (apps/hvac-web/src/api/work-orders.ts).
// Pages pass the platform Gateway.

import type { Gateway } from './gateway';
import type { WorkOrder, WorkOrderDraft } from './work-orders';

const siteWorkOrders = (siteId: string) => `/api/v1/sites/${encodeURIComponent(siteId)}/work-orders`;

/** The work orders raised from one alarm (at most 20, as the web's 关联工单 reads them). */
export const alarmWorkOrders = (gateway: Gateway, siteId: string, alarmId: string) =>
  gateway.get<{ items: WorkOrder[] }>(`${siteWorkOrders(siteId)}?sourceDomain=ALARM&sourceRef=${encodeURIComponent(alarmId)}&limit=20`)
    .then((response) => response.items);

/** Opens a work order that comes from the alarm, unassigned and unscheduled, as the web's does. */
export const createAlarmWorkOrder = (gateway: Gateway, siteId: string, alarmId: string, draft: WorkOrderDraft, idempotencyKey: string) =>
  gateway.post<WorkOrder>(siteWorkOrders(siteId), {
    title: draft.title.trim(),
    description: draft.description.trim(),
    priority: draft.priority,
    sourceReferences: [{ domain: 'ALARM', resourceId: alarmId, relationship: 'ORIGIN' }],
    assigneeId: null,
    teamId: null,
    scheduledStart: null,
    dueAt: null,
  }, { 'Idempotency-Key': idempotencyKey });
