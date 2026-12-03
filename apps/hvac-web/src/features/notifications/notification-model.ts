import type { WorkOrder, WorkOrderPriority } from '../../api/work-orders.ts';
import type { Alarm, AlarmSeverity } from '../alarms/alarm-api.ts';
import type { Command, CommandStatus } from '../control/command-api.ts';
import type { SeverityLevel } from '../../lib/operator-format.ts';

// 通知 answers one question: what changed since the operator last looked. It is a feed of events from the
// pages that own them (告警, 工单, 运行控制); handling happens there, so every item only links back.

export type NotificationSource = 'alarm' | 'work' | 'command';

export interface NotificationItem {
  /** Names the event, not the object: a new event on the same alarm or work order is unread again. */
  readonly key: string;
  readonly source: NotificationSource;
  readonly level: SeverityLevel;
  readonly title: string;
  /** What happened, after the time: 开始, 恢复, 分配给当前账号, 待审批… */
  readonly event: string;
  readonly at: string;
  readonly facts: readonly string[];
  /** Assigned to the signed-in account. */
  readonly mine: boolean;
  readonly to: '/operations/alarms' | '/operations/work-center' | '/operations/control';
  readonly inspect: string;
}

export const SOURCE_LABEL: Readonly<Record<NotificationSource, string>> = { alarm: '告警', work: '工单', command: '指令' };
export const SOURCE_ACTION: Readonly<Record<NotificationSource, string>> = { alarm: '前往告警', work: '前往工单', command: '前往运行控制' };

const ALARM_LEVEL: Readonly<Record<AlarmSeverity, SeverityLevel>> = { CRITICAL: 'critical', MAJOR: 'major', MINOR: 'minor', WARNING: 'warning', INFO: 'info' };
const PRIORITY_LEVEL: Readonly<Record<WorkOrderPriority, SeverityLevel>> = { URGENT: 'critical', HIGH: 'major', MEDIUM: 'minor', LOW: 'info' };
const PRIORITY_LABEL: Readonly<Record<WorkOrderPriority, string>> = { URGENT: '紧急', HIGH: '高优先级', MEDIUM: '中优先级', LOW: '低优先级' };
const WORK_EVENT: Readonly<Record<WorkOrder['timeline'][number]['operation'], string>> = {
  CREATE: '新建',
  OPEN: '转为待处理',
  ASSIGN: '已指派',
  UNASSIGN: '取消指派',
  SCHEDULE: '已排期',
  START: '开始处理',
  BLOCK: '受阻',
  RESUME: '恢复处理',
  COMPLETE: '已完成',
  CANCEL: '已取消',
  REOPEN: '重新打开',
};

/** Commands that wait on a person or did not take effect. Ones that worked are not news to anyone but the sender. */
const COMMAND_EVENT: Partial<Readonly<Record<CommandStatus, { readonly event: string; readonly level: SeverityLevel }>>> = {
  AWAITING_APPROVAL: { event: '待审批', level: 'major' },
  OUTCOME_UNKNOWN: { event: '现场未回复，需确认是否生效', level: 'major' },
  FAILED: { event: '执行失败', level: 'minor' },
  REJECTED: { event: '被拒绝', level: 'minor' },
  EXPIRED: { event: '已过期未执行', level: 'minor' },
};

export interface NotificationSources {
  readonly activeAlarms: readonly Alarm[];
  readonly clearedAlarms: readonly Alarm[];
  readonly workOrders: readonly WorkOrder[];
  readonly commands: readonly Command[];
}

export interface NotificationContext {
  readonly principalId: string;
  readonly deviceName: (deviceId: string) => string;
  readonly commandTitle: (command: Command) => { readonly title: string; readonly target: string };
}

const clearedAt = (alarm: Alarm) => alarm.clearedAt ?? alarm.lastOccurredAt;

/**
 * Alarms of the same name cleared in the same minute are one item: a gateway coming back clears a dozen
 * 「…读数长时间没有更新」 at once.
 */
function mergeClearedTogether(alarms: readonly Alarm[]): { readonly alarm: Alarm; readonly count: number }[] {
  const rows = new Map<string, { alarm: Alarm; count: number }>();
  for (const alarm of alarms) {
    const key = `${alarm.title}\n${clearedAt(alarm).slice(0, 16)}`;
    const row = rows.get(key);
    if (row === undefined) rows.set(key, { alarm, count: 1 });
    else row.count += 1;
  }
  return [...rows.values()];
}

/** Every event newest first; equal times keep the more severe first. */
export function buildNotifications(sources: NotificationSources, context: NotificationContext): NotificationItem[] {
  const { principalId, deviceName, commandTitle } = context;
  const where = (alarm: Alarm) => (alarm.deviceId ? deviceName(alarm.deviceId) : '站点');
  const items: NotificationItem[] = [
    ...sources.activeAlarms.map((alarm): NotificationItem => ({
      key: `alarm:${alarm.alarmId}:active`,
      source: 'alarm',
      level: ALARM_LEVEL[alarm.currentSeverity],
      title: alarm.title,
      event: '开始',
      at: alarm.firstOccurredAt,
      facts: [where(alarm), alarm.acknowledgement ? '已确认' : '未确认'],
      mine: alarm.assigneeId === principalId,
      to: '/operations/alarms',
      inspect: alarm.alarmId,
    })),
    ...mergeClearedTogether(sources.clearedAlarms).map(({ alarm, count }): NotificationItem => ({
      key: `alarm:${alarm.alarmId}:cleared`,
      source: 'alarm',
      level: 'info',
      title: count > 1 ? `${alarm.title}（同时恢复 ${count} 条）` : alarm.title,
      event: '恢复',
      at: clearedAt(alarm),
      facts: [count > 1 ? '多台设备' : where(alarm), alarm.acknowledgement ? '已确认' : '未确认'],
      mine: alarm.assigneeId === principalId,
      to: '/operations/alarms',
      inspect: alarm.alarmId,
    })),
    ...sources.workOrders.flatMap((order): NotificationItem[] => {
      const last = order.timeline.at(-1);
      if (!last) return [];
      const mine = order.assigneeId === principalId;
      const assignedToMe = last.operation === 'ASSIGN' && last.assigneeId === principalId;
      return [{
        key: `work:${order.workOrderId}:${last.version}`,
        source: 'work',
        level: PRIORITY_LEVEL[order.priority],
        title: order.title,
        event: assignedToMe ? '分配给当前账号' : WORK_EVENT[last.operation],
        at: last.occurredAt,
        facts: [PRIORITY_LABEL[order.priority], order.assigneeId ? (mine ? '当前账号负责' : '其他人员负责') : '未指派'],
        mine,
        to: '/operations/work-center',
        inspect: order.workOrderId,
      }];
    }),
    ...sources.commands.flatMap((command): NotificationItem[] => {
      const presentation = COMMAND_EVENT[command.status];
      if (!presentation) return [];
      const summary = commandTitle(command);
      return [{
        key: `command:${command.commandId}:${command.status}`,
        source: 'command',
        level: presentation.level,
        title: summary.title,
        event: presentation.event,
        at: command.updatedAt,
        facts: [summary.target],
        mine: false,
        to: '/operations/control',
        inspect: command.commandId,
      }];
    }),
  ];
  const rank: Readonly<Record<SeverityLevel, number>> = { critical: 0, major: 1, minor: 2, warning: 3, info: 4 };
  return items.sort((left, right) => Date.parse(right.at) - Date.parse(left.at) || rank[left.level] - rank[right.level]);
}

/** What the browser remembers per account and Site: everything up to `seenUntil` is read, plus single items opened since. */
export interface ReadState {
  readonly seenUntil: string | null;
  readonly opened: readonly string[];
}

export const EMPTY_READ_STATE: ReadState = { seenUntil: null, opened: [] };

export function isUnread(item: Pick<NotificationItem, 'key' | 'at'>, state: ReadState): boolean {
  if (state.opened.includes(item.key)) return false;
  return state.seenUntil === null || Date.parse(item.at) > Date.parse(state.seenUntil);
}

/** Everything shown is read. The mark is the newer of now and the newest item, so a clock a little behind the server cannot leave one unread. */
export function markAllRead(items: readonly Pick<NotificationItem, 'at'>[], now: number): ReadState {
  const newest = Math.max(now, ...items.map((item) => Date.parse(item.at)).filter(Number.isFinite));
  return { seenUntil: new Date(newest).toISOString(), opened: [] };
}

const OPENED_LIMIT = 200;

export function markOneRead(state: ReadState, key: string): ReadState {
  if (state.opened.includes(key)) return state;
  return { seenUntil: state.seenUntil, opened: [key, ...state.opened].slice(0, OPENED_LIMIT) };
}

export function parseReadState(raw: string | null): ReadState {
  if (!raw) return EMPTY_READ_STATE;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return EMPTY_READ_STATE;
    const seenUntil: unknown = Reflect.get(value, 'seenUntil');
    const opened: unknown = Reflect.get(value, 'opened');
    return {
      seenUntil: typeof seenUntil === 'string' && Number.isFinite(Date.parse(seenUntil)) ? seenUntil : null,
      opened: Array.isArray(opened) ? opened.filter((key): key is string => typeof key === 'string').slice(0, OPENED_LIMIT) : [],
    };
  } catch {
    return EMPTY_READ_STATE;
  }
}

export type NotificationView = 'unread' | 'mine' | 'all';

export function filterNotifications(items: readonly NotificationItem[], view: NotificationView, state: ReadState): NotificationItem[] {
  if (view === 'unread') return items.filter((item) => isUnread(item, state));
  if (view === 'mine') return items.filter((item) => item.mine);
  return [...items];
}

/** Today, yesterday and earlier, in the Site's time zone. `dayOf` turns an instant into that zone's date. */
export function groupByDay<T extends Pick<NotificationItem, 'at'>>(
  items: readonly T[],
  now: number,
  dayOf: (ms: number) => string,
): { readonly label: '今天' | '昨天' | '更早'; readonly items: T[] }[] {
  const today = dayOf(now);
  const yesterday = dayOf(now - 86_400_000);
  const groups: Record<'今天' | '昨天' | '更早', T[]> = { 今天: [], 昨天: [], 更早: [] };
  for (const item of items) {
    const day = dayOf(Date.parse(item.at));
    groups[day === today ? '今天' : day === yesterday ? '昨天' : '更早'].push(item);
  }
  return (['今天', '昨天', '更早'] as const).filter((label) => groups[label].length > 0).map((label) => ({ label, items: groups[label] }));
}
