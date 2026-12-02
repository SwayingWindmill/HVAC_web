import type { WorkOrder, WorkOrderPriority, WorkOrderStatus } from '../../api/work-orders.ts';
import type { SeverityLevel } from '../../lib/operator-format.ts';

// The work-order page answers one question (DESIGN.md §5.3, 工作队列): which orders wait, and which one first?
// Unfinished orders are grouped by when they are due, overdue on top; within a group the most urgent leads.

export const OPEN_STATUSES: readonly WorkOrderStatus[] = ['OPEN', 'IN_PROGRESS', 'BLOCKED'];
const DONE_STATUSES: readonly WorkOrderStatus[] = ['COMPLETED', 'CANCELLED'];
const PRIORITY_RANK: Readonly<Record<WorkOrderPriority, number>> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Priority as the shared severity shapes draw it: urgent ◆, high ▲, medium ●, low ○. */
export const PRIORITY_LEVEL: Readonly<Record<WorkOrderPriority, SeverityLevel>> = { URGENT: 'critical', HIGH: 'major', MEDIUM: 'minor', LOW: 'info' };

export const isOpen = (order: Pick<WorkOrder, 'status'>): boolean => OPEN_STATUSES.includes(order.status);
export const isDone = (order: Pick<WorkOrder, 'status'>): boolean => DONE_STATUSES.includes(order.status);

const dueOf = (order: Pick<WorkOrder, 'dueAt'>) => {
  const due = order.dueAt ? Date.parse(order.dueAt) : Number.NaN;
  return Number.isFinite(due) ? due : Number.POSITIVE_INFINITY;
};

/** An unfinished order whose due time has passed. */
export function isOverdue(order: Pick<WorkOrder, 'status' | 'dueAt'>, now: number): boolean {
  return isOpen(order) && dueOf(order) < now;
}

/** The Site's calendar day of an instant, e.g. 2026-12-01, so "today" follows the Site and not the browser. */
function dayOf(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

const daysBetween = (fromDay: string, toDay: string) => Math.round((Date.parse(toDay) - Date.parse(fromDay)) / DAY_MS);

export type DueBucket = 'overdue' | 'today' | 'week' | 'later' | 'none';
export const DUE_BUCKETS: readonly DueBucket[] = ['overdue', 'today', 'week', 'later', 'none'];
export const DUE_BUCKET_LABELS: Readonly<Record<DueBucket, string>> = {
  overdue: '已超期',
  today: '今天到期',
  week: '7 天内到期',
  later: '以后到期',
  none: '没有截止时间',
};

/** Which due group an unfinished order falls in, by the Site's calendar. */
export function dueBucket(order: Pick<WorkOrder, 'status' | 'dueAt'>, now: number, timeZone: string): DueBucket {
  const due = dueOf(order);
  if (!Number.isFinite(due)) return 'none';
  if (due < now) return 'overdue';
  const days = daysBetween(dayOf(now, timeZone), dayOf(due, timeZone));
  return days === 0 ? 'today' : days <= 7 ? 'week' : 'later';
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** When an order is due, said the way people say it: 超期 2 天, 今天 17:00, 明天 09:00, 周四, 12/18. */
export function dueLabel(order: Pick<WorkOrder, 'status' | 'dueAt'>, now: number, timeZone: string): string | null {
  const due = dueOf(order);
  if (!Number.isFinite(due)) return null;
  if (isOverdue(order, now)) {
    const late = now - due;
    if (late < HOUR_MS) return `超期 ${Math.max(1, Math.floor(late / 60_000))} 分钟`;
    if (late < DAY_MS) return `超期 ${Math.floor(late / HOUR_MS)} 小时`;
    return `超期 ${Math.floor(late / DAY_MS)} 天`;
  }
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(due));
  const dueDay = dayOf(due, timeZone);
  const days = daysBetween(dayOf(now, timeZone), dueDay);
  if (days === 0) return `今天 ${clock}`;
  if (days === 1) return `明天 ${clock}`;
  if (days > 1 && days <= 6) return WEEKDAYS[new Date(`${dueDay}T00:00:00Z`).getUTCDay()]!;
  return `${dueDay.slice(5, 7)}/${dueDay.slice(8, 10)}`;
}

/**
 * Unfinished orders first, by due group (overdue on top), then priority, the nearest due time and the newest.
 * Finished orders follow, most recently closed first.
 */
export function sortQueue<T extends Pick<WorkOrder, 'status' | 'priority' | 'dueAt' | 'createdAt' | 'updatedAt'>>(orders: readonly T[], now: number, timeZone: string): T[] {
  return [...orders].sort((left, right) => {
    const leftOpen = isOpen(left);
    const rightOpen = isOpen(right);
    if (leftOpen !== rightOpen) return leftOpen ? -1 : 1;
    if (!leftOpen) return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    return DUE_BUCKETS.indexOf(dueBucket(left, now, timeZone)) - DUE_BUCKETS.indexOf(dueBucket(right, now, timeZone))
      || PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
      || dueOf(left) - dueOf(right)
      || Date.parse(right.createdAt) - Date.parse(left.createdAt);
  });
}

/** Consecutive orders of a sorted list under their due group; finished orders form one unnamed group. */
export function groupByDue<T extends Pick<WorkOrder, 'status' | 'dueAt'>>(sorted: readonly T[], now: number, timeZone: string): { readonly key: DueBucket | 'done'; readonly items: readonly T[] }[] {
  const groups: { key: DueBucket | 'done'; items: T[] }[] = [];
  for (const order of sorted) {
    const key = isOpen(order) ? dueBucket(order, now, timeZone) : 'done';
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(order);
    else groups.push({ key, items: [order] });
  }
  return groups;
}

export type WorkCenterView = 'open' | 'mine' | 'overdue' | 'unassigned' | 'blocked' | 'done' | 'all';
export const WORK_CENTER_VIEWS = ['open', 'mine', 'overdue', 'unassigned', 'blocked', 'done', 'all'] as const satisfies readonly WorkCenterView[];

/** Whether an unfinished order belongs in one of the views drawn from the open orders. */
export function inOpenView(view: Exclude<WorkCenterView, 'done' | 'all'>, order: Pick<WorkOrder, 'status' | 'dueAt' | 'assigneeId'>, myId: string, now: number): boolean {
  if (!isOpen(order)) return false;
  switch (view) {
    case 'open': return true;
    case 'mine': return order.assigneeId === myId;
    case 'overdue': return isOverdue(order, now);
    case 'unassigned': return !order.assigneeId;
    case 'blocked': return order.status === 'BLOCKED';
  }
}

/** One page of a list, with the page clamped into range. */
export function pageOf<T>(items: readonly T[], page: number, size: number): { readonly items: readonly T[]; readonly page: number; readonly pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { items: items.slice((current - 1) * size, current * size), page: current, pages };
}
