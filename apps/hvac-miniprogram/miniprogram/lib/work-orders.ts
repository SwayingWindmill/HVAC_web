// Work orders as the alarm page shows and starts them: the ones raised from this alarm, and the draft
// a new one opens with. Priorities, statuses and the draft are the web's
// (apps/hvac-web/src/features/work-orders/work-order-presentation.tsx and AlarmDetailPane's 创建工单).

import type { Alarm, AlarmSeverity } from './alarms';

export type WorkOrderPriority = 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';
export type WorkOrderStatus = 'DRAFT' | 'OPEN' | 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' | 'CANCELLED';

/** The Work Order owner's work order, as the Gateway returns it (the fields the mini program reads). */
export interface WorkOrder {
  readonly workOrderId: string;
  readonly title: string;
  readonly priority: WorkOrderPriority;
  readonly status: WorkOrderStatus;
  readonly createdAt: string;
}

export const PRIORITY_LABELS: Readonly<Record<WorkOrderPriority, string>> = {
  URGENT: '紧急',
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
};

/** Most urgent first, as the priority picker lists them. */
export const PRIORITY_OPTIONS: readonly { readonly value: WorkOrderPriority; readonly label: string }[] =
  (['URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const).map((value) => ({ value, label: PRIORITY_LABELS[value] }));

export const STATUS_LABELS: Readonly<Record<WorkOrderStatus, string>> = {
  DRAFT: '草稿',
  OPEN: '待处理',
  IN_PROGRESS: '处理中',
  BLOCKED: '受阻',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

/** A new work order is as urgent as the alarm it comes from (the web's PRIORITY_BY_SEVERITY). */
export const PRIORITY_BY_SEVERITY: Readonly<Record<AlarmSeverity, WorkOrderPriority>> = {
  CRITICAL: 'URGENT',
  MAJOR: 'HIGH',
  MINOR: 'MEDIUM',
  WARNING: 'LOW',
  INFO: 'LOW',
};

export interface WorkOrderDraft {
  readonly title: string;
  readonly priority: WorkOrderPriority;
  readonly description: string;
}

/** What 建工单 opens with: the device and the alarm's title, its urgency, and its explanation. */
export const alarmWorkOrderDraft = (alarm: Alarm, deviceName: string | null): WorkOrderDraft => ({
  title: deviceName ? `${deviceName}：${alarm.title}` : alarm.title,
  priority: PRIORITY_BY_SEVERITY[alarm.currentSeverity],
  description: alarm.summary,
});

// The Work Order owner's limits, in UTF-8 bytes (libs/workordermodel: title 256, description 4096).
const TITLE_BYTES = 256;
const DESCRIPTION_BYTES = 4096;

const utf8Bytes = (text: string) => {
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
};

/** What stops the draft being sent, in the words the form shows; empty when it can go. */
export function draftProblem(draft: WorkOrderDraft): string {
  const title = draft.title.trim();
  const description = draft.description.trim();
  if (title === '') return '请填写标题。';
  if (utf8Bytes(title) > TITLE_BYTES) return '标题太长了，最多约 85 个字。';
  if (description === '') return '请写下要做什么，比如：检查布水器喷嘴是否堵塞并清理。';
  if (utf8Bytes(description) > DESCRIPTION_BYTES) return '说明太长了，最多约 1300 个字。';
  return '';
}

/** The alarm's work orders, newest first, each with its status; finished ones are greyed. */
export const presentWorkOrders = (workOrders: readonly WorkOrder[]) => [...workOrders]
  .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
  .map((workOrder) => ({
    workOrderId: workOrder.workOrderId,
    title: workOrder.title,
    status: STATUS_LABELS[workOrder.status],
    done: workOrder.status === 'COMPLETED' || workOrder.status === 'CANCELLED',
  }));
