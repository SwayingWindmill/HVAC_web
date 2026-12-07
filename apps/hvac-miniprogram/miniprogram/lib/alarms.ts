// What the 告警 tab shows: the Site's alarms themselves, what is happening and what cleared lately, and
// one alarm with what an operator needs to acknowledge it, take it on or raise a work order from it. Severity names,
// order and durations are the web's (apps/hvac-web/src/features/alarms/alarm-presentation.tsx).

import { siteDateTime, siteDay, siteWhen } from './today';

export type AlarmSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR' | 'WARNING' | 'INFO';

/** The Alarm owner's alarm, as the Gateway returns it (the fields the mini program reads). */
export interface Alarm {
  readonly alarmId: string;
  readonly siteId: string;
  readonly deviceId?: string;
  readonly title: string;
  readonly summary: string;
  readonly condition: 'ACTIVE' | 'CLEARED';
  readonly currentSeverity: AlarmSeverity;
  /** null (or absent) until someone acknowledges it. */
  readonly acknowledgement?: { readonly acknowledgedAt: string; readonly acknowledgedBy: string; readonly comment?: string } | null;
  readonly occurrenceCount: number;
  readonly firstOccurredAt: string;
  readonly lastOccurredAt: string;
  readonly clearedAt?: string | null;
  /** Who is handling it; absent until someone takes it on. */
  readonly assigneeId?: string | null;
  /** Each change bumps it; 由我处理 names the version it was read at. */
  readonly version: number;
}

/** What the reader may do to an alarm beyond acknowledging it, from /api/v1/principal's capabilities. */
export interface AlarmPermissions {
  readonly claim: boolean;
  readonly createWorkOrder: boolean;
}

/** Reads the capabilities the web's alarm actions check (alarm.assign, work-order.create); missing ones fail closed. */
export function alarmPermissions(principal: { readonly authorization?: { readonly capabilities?: readonly string[] } } | null | undefined): AlarmPermissions {
  const capabilities = principal?.authorization?.capabilities;
  const has = (capability: string) => Array.isArray(capabilities) && capabilities.includes(capability);
  return { claim: has('alarm.assign'), createWorkOrder: has('work-order.create') };
}

const SEVERITY_ORDER: readonly AlarmSeverity[] = ['CRITICAL', 'MAJOR', 'MINOR', 'WARNING', 'INFO'];

export const SEVERITY_LABELS: Readonly<Record<AlarmSeverity, string>> = {
  CRITICAL: '紧急',
  MAJOR: '重要',
  MINOR: '次要',
  WARNING: '预警',
  INFO: '提示',
};

/** The shape each severity is drawn with (assets/severity/<level>.svg), so it reads without colour too. */
const level = (severity: AlarmSeverity) => severity.toLowerCase();

/** Happening or cleared, and whether someone is on it: 正在发生 · 未确认. */
const stateOf = (alarm: Alarm) => `${alarm.condition === 'ACTIVE' ? '正在发生' : '已恢复'} · ${alarm.acknowledgement == null ? '未确认' : '已确认'}`;

/** A length of time in the units an operator reads: minutes, then hours and minutes, then days and hours. */
function formatSpan(milliseconds: number): string {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时 ${minutes % 60} 分`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

const when = (at: string, todayStart: string | null) => (todayStart === null ? '' : siteWhen(at, todayStart));

/** Most severe first, then the most recent (the web's sortAlarmsForOperators). */
const bySeverity = (left: Alarm, right: Alarm) =>
  SEVERITY_ORDER.indexOf(left.currentSeverity) - SEVERITY_ORDER.indexOf(right.currentSeverity)
  || Date.parse(right.lastOccurredAt) - Date.parse(left.lastOccurredAt);

// People are named relative to the reader until there is a user directory, as on the web.
const person = (principalId: string, me: string) => (principalId === me ? '我' : '其他人员');

const NO_PERMISSIONS: AlarmPermissions = { claim: false, createWorkOrder: false };

export function presentAlarm(alarm: Alarm, context: { readonly deviceName: string | null; readonly now: Date; readonly todayStart: string | null; readonly me: string; readonly can?: AlarmPermissions }) {
  const { deviceName, now, todayStart, me, can = NO_PERMISSIONS } = context;
  const assignee = alarm.assigneeId ?? null;
  const activeNow = alarm.condition === 'ACTIVE';
  const end = activeNow ? now.getTime() : Date.parse(alarm.clearedAt ?? alarm.lastOccurredAt);
  // Each fact with its lucide icon (assets/icon, #677).
  const facts = [
    ...(deviceName === null ? [] : [{ label: '设备', icon: 'cpu', value: deviceName }]),
    ...(todayStart === null ? [] : [{ label: '开始', icon: 'clock', value: when(alarm.firstOccurredAt, todayStart) }]),
    ...(todayStart === null || activeNow ? [] : [{ label: '恢复', icon: 'circle-check', value: when(alarm.clearedAt ?? alarm.lastOccurredAt, todayStart) }]),
    { label: activeNow ? '已经持续' : '持续了', icon: 'timer', value: formatSpan(end - Date.parse(alarm.firstOccurredAt)) },
    { label: '报过', icon: 'repeat', value: `${alarm.occurrenceCount} 次` },
    { label: '负责人', icon: 'user-check', value: assignee === null ? '未分配' : person(assignee, me) },
  ];
  const acknowledgement = alarm.acknowledgement ?? null;
  // As on the web: only an alarm still happening is taken on, and not again by whoever has it.
  const canClaim = can.claim && activeNow && assignee !== me;
  return {
    level: level(alarm.currentSeverity),
    severity: SEVERITY_LABELS[alarm.currentSeverity],
    state: stateOf(alarm),
    title: alarm.title,
    summary: alarm.summary,
    facts,
    acknowledgement: acknowledgement === null ? null : {
      who: person(acknowledgement.acknowledgedBy, me),
      when: when(acknowledgement.acknowledgedAt, todayStart),
      comment: acknowledgement.comment ?? '',
    },
    canAcknowledge: acknowledgement === null,
    canClaim,
    canCreateWorkOrder: can.createWorkOrder,
    // One filled button at the foot, for the step most likely next: acknowledge first, then a work
    // order, then taking it on; the others sit beside it outlined.
    primaryAction: (acknowledgement === null ? 'acknowledge' : can.createWorkOrder ? 'workOrder' : canClaim ? 'claim' : null) as 'acknowledge' | 'workOrder' | 'claim' | null,
    acknowledgeNote: activeNow ? '确认表示有人在处理，告警不会因此消失；读数恢复后它自己恢复。' : '这条告警已经恢复了，确认只是记下有人看过。',
  };
}

/**
 * 告警详情's hero (照系统警告框): the severity's symbol, the title, and how long it has gone on; then
 * its handling as steps (照「地图」的路线): found, acknowledged, taken on, back to normal.
 */
export function presentAlarmHero(alarm: Alarm, context: { readonly now: Date; readonly todayStart: string | null; readonly me: string }) {
  const { now, todayStart, me } = context;
  const activeNow = alarm.condition === 'ACTIVE';
  const assignee = alarm.assigneeId ?? null;
  const acknowledgement = alarm.acknowledgement ?? null;
  const span = formatSpan((activeNow ? now.getTime() : Date.parse(alarm.clearedAt ?? alarm.lastOccurredAt)) - Date.parse(alarm.firstOccurredAt));
  const eyebrow = activeNow && assignee === me ? '你在处理' : `${SEVERITY_LABELS[alarm.currentSeverity]}告警`;
  const steps = [
    { key: 'found', title: '发现异常', detail: `报过 ${alarm.occurrenceCount} 次`, time: when(alarm.firstOccurredAt, todayStart), done: true },
    acknowledgement === null
      ? { key: 'ack', title: '还没人确认', detail: '', time: '', done: false }
      : { key: 'ack', title: `${person(acknowledgement.acknowledgedBy, me)}确认了`, detail: acknowledgement.comment ?? '', time: when(acknowledgement.acknowledgedAt, todayStart), done: true },
    assignee === null
      ? { key: 'claim', title: '还没人接手', detail: '', time: '', done: false }
      : { key: 'claim', title: assignee === me ? '你接手了' : '其他人员接手了', detail: '', time: '', done: true },
    activeNow
      ? { key: 'clear', title: '恢复正常', detail: '读数恢复后会自动记录', time: '', done: false }
      : { key: 'clear', title: '恢复正常', detail: '', time: when(alarm.clearedAt ?? alarm.lastOccurredAt, todayStart), done: true },
  ];
  return {
    level: level(alarm.currentSeverity),
    eyebrow,
    duration: activeNow ? `已经持续 ${span}` : `持续了 ${span}，已恢复`,
    steps,
  };
}

/**
 * What 问助手 asks, as the web's 解释 does: the alarm by its title, when it began in Site time, whether
 * it has cleared, and its device, so the assistant reads the one meant among alarms of the same name.
 */
export function explainAlarmQuestion(alarm: Alarm, deviceName: string | null, todayStart: string | null): string {
  const began = todayStart === null ? '' : `${siteDateTime(alarm.firstOccurredAt, todayStart)} 开始`;
  const cleared = alarm.condition === 'CLEARED' ? (began ? '、已恢复' : '已恢复') : '';
  const lead = began || cleared ? `${began}${cleared}的告警` : '告警';
  return `${lead}「${alarm.title}」${deviceName ? `（${deviceName}）` : ''}是怎么回事？`;
}

// The latest cleared alarms the page lists; the web's 告警 page has them all.
const RECENTLY_CLEARED = 20;

const EMPTY = {
  active: { all: '现在没有正在发生的告警。', unacknowledged: '正在发生的告警都有人确认了。' },
  cleared: { all: '最近没有恢复的告警。', unacknowledged: '最近恢复的告警都有人确认过。' },
} as const;

/** Happening with no one on them yet: what the 告警 tab's badge counts. */
export const waitingCount = (active: readonly Alarm[]) => active.filter((alarm) => alarm.acknowledgement == null).length;

interface Status {
  readonly label: '未确认' | '已确认';
  /** `waiting`: happening with no one on it, the orange that asks for attention; `quiet`: grey. */
  readonly tone: 'waiting' | 'quiet';
}

/**
 * One alarm on the 告警 page: its severity and title, when it began or cleared, and whether someone
 * is on it. A cleared one is greyed and only says 未确认 when no one saw it (#677).
 */
function row(alarm: Alarm, when: string) {
  const waiting = alarm.acknowledgement == null;
  const cleared = alarm.condition === 'CLEARED';
  const status: Status | null = !cleared ? { label: waiting ? '未确认' : '已确认', tone: waiting ? 'waiting' : 'quiet' }
    : waiting ? { label: '未确认', tone: 'quiet' } : null;
  return {
    alarmId: alarm.alarmId,
    title: alarm.title,
    level: level(alarm.currentSeverity),
    severity: SEVERITY_LABELS[alarm.currentSeverity],
    when,
    status,
    /** 共 3 条 when alarms of the same name cleared at the same minute. */
    count: '',
    cleared,
  };
}

type Row = ReturnType<typeof row>;

const clearedAt = (alarm: Alarm) => alarm.clearedAt ?? alarm.lastOccurredAt;

/**
 * The 告警 page: what is happening, in one list, most severe first; then what cleared lately, by Site
 * day, newest first. Without the Site's midnight there are no times and no days to group by.
 */
export function presentFeed(active: readonly Alarm[], cleared: readonly Alarm[], todayStart: string | null, filter: { readonly unacknowledgedOnly: boolean }) {
  const keeps = (alarm: Alarm) => !filter.unacknowledgedOnly || alarm.acknowledgement == null;
  const which = filter.unacknowledgedOnly ? 'unacknowledged' : 'all';
  const waiting = waitingCount(active);

  const happening = active.filter(keeps).sort(bySeverity)
    .map((alarm) => row(alarm, todayStart === null ? '' : `${siteWhen(alarm.firstOccurredAt, todayStart)} 开始`));

  // Alarms of the same name cleared at the same minute on a day are one row: a gateway coming back
  // clears a dozen 「…读数长时间没有更新」 at once. It opens the newest, or one no one saw if any,
  // so that one stays reachable.
  const days: { day: string; rows: Row[]; seen: Map<string, { row: Row; count: number }> }[] = [];
  const latest = [...cleared].sort((left, right) => Date.parse(clearedAt(right)) - Date.parse(clearedAt(left))).slice(0, RECENTLY_CLEARED);
  for (const alarm of latest.filter(keeps)) {
    const at = todayStart === null ? null : siteDay(clearedAt(alarm), todayStart);
    const entry = row(alarm, at === null ? '' : `${at.time} 恢复`);
    let day = days[days.length - 1];
    if (day === undefined || day.day !== (at?.day ?? '')) {
      day = { day: at?.day ?? '', rows: [], seen: new Map() };
      days.push(day);
    }
    const key = `${alarm.title}\n${entry.when}`;
    const same = entry.when === '' ? undefined : day.seen.get(key);
    if (same === undefined) {
      day.seen.set(key, { row: entry, count: 1 });
      day.rows.push(entry);
      continue;
    }
    same.count += 1;
    same.row.count = `共 ${same.count} 条`;
    if (same.row.status === null && entry.status !== null) {
      same.row.status = entry.status;
      same.row.alarmId = entry.alarmId;
    }
  }

  return {
    sections: [
      {
        title: '正在发生',
        count: String(active.length),
        caption: active.length === 0 ? '' : waiting === 0 ? '都有人确认了' : `${waiting} 条没人确认`,
        groups: happening.length === 0 ? [] : [{ day: '', rows: happening }],
        empty: happening.length > 0 ? '' : EMPTY.active[which],
      },
      { title: '最近恢复', count: '', caption: '', groups: days.map(({ day, rows }) => ({ day, rows })), empty: days.length > 0 ? '' : EMPTY.cleared[which] },
    ],
    needsAttention: waiting,
  };
}
