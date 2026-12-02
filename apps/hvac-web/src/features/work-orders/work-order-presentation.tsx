import type { WorkOrder, WorkOrderPriority, WorkOrderStatus } from '@/api/work-orders';
export { OPEN_STATUSES } from './work-order-queue';

export const PRIORITY_LABELS: Readonly<Record<WorkOrderPriority, string>> = {
  URGENT: '紧急',
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
};

export const STATUS_LABELS: Readonly<Record<WorkOrderStatus, string>> = {
  DRAFT: '草稿',
  OPEN: '待处理',
  IN_PROGRESS: '处理中',
  BLOCKED: '受阻',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

const PRIORITY_ORDER: readonly WorkOrderPriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];

/** Most urgent first, then the newest. */
export function sortWorkOrdersForOperators(workOrders: readonly WorkOrder[]): WorkOrder[] {
  return [...workOrders].sort((left, right) => PRIORITY_ORDER.indexOf(left.priority) - PRIORITY_ORDER.indexOf(right.priority)
    || Date.parse(right.createdAt) - Date.parse(left.createdAt));
}
