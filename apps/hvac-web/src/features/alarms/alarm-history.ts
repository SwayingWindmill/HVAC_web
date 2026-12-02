import type { Alarm, AlarmSeverity } from './alarm-api';

// What the Site's alarm history says at a glance: how many were raised each day and where.

export type DailyAlarmCounts = { readonly day: string; readonly label: string } & Readonly<Record<AlarmSeverity, number>>;

const siteDay = (instant: number, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);

/** Alarms raised per Site-local day for the last `days` days (today included), by the severity they were raised at. */
export function alarmDailyCounts(alarms: readonly Alarm[], timeZone: string, days: number, now: number): DailyAlarmCounts[] {
  const rows = new Map<string, Record<AlarmSeverity, number>>();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    rows.set(siteDay(now - offset * 86_400_000, timeZone), { CRITICAL: 0, MAJOR: 0, MINOR: 0, WARNING: 0, INFO: 0 });
  }
  for (const alarm of alarms) {
    const counts = rows.get(siteDay(Date.parse(alarm.firstOccurredAt), timeZone));
    const raisedAt = alarm.timeline.find((entry) => entry.operation === 'PUBLISH')?.currentSeverity ?? alarm.peakSeverity;
    if (counts) counts[raisedAt] += 1;
  }
  return [...rows.entries()].map(([day, counts]) => ({ day, label: `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`, ...counts }));
}

/** Devices by how many alarms they raised, most first; Site-level alarms count under no device. */
export function alarmsByDevice(alarms: readonly Alarm[]): { readonly deviceId: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const alarm of alarms) if (alarm.deviceId) counts.set(alarm.deviceId, (counts.get(alarm.deviceId) ?? 0) + 1);
  return [...counts.entries()].map(([deviceId, count]) => ({ deviceId, count })).sort((left, right) => right.count - left.count);
}

/** Mean time from raise to clear over the alarms that have cleared, in milliseconds; null when none have. */
export function meanTimeToClear(alarms: readonly Alarm[]): number | null {
  const durations = alarms
    .filter((alarm) => alarm.condition === 'CLEARED' && alarm.clearedAt)
    .map((alarm) => Date.parse(alarm.clearedAt!) - Date.parse(alarm.firstOccurredAt));
  return durations.length === 0 ? null : durations.reduce((sum, value) => sum + value, 0) / durations.length;
}

/** Alarms raised on the last `days` Site-local days, today included: the window the trend, ranking and recovery time share. */
export function alarmsInWindow(alarms: readonly Alarm[], timeZone: string, days: number, now: number): Alarm[] {
  const first = siteDay(now - (days - 1) * 86_400_000, timeZone);
  return alarms.filter((alarm) => siteDay(Date.parse(alarm.firstOccurredAt), timeZone) >= first);
}

const SEVERITY_RANK: Readonly<Record<AlarmSeverity, number>> = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3, INFO: 4 };
const TONE: Readonly<Record<AlarmSeverity, 'critical' | 'major' | 'minor' | 'warning' | 'info'>> = {
  CRITICAL: 'critical', MAJOR: 'major', MINOR: 'minor', WARNING: 'warning', INFO: 'info',
};

export interface AlarmPageStatus {
  readonly tone: 'normal' | 'critical' | 'major' | 'minor' | 'warning' | 'info';
  readonly text: string;
  /** Unacknowledged alarms exist, so the row offers to show only those. */
  readonly unacknowledged: number;
}

/**
 * The 告警 page's one-line answer to "what waits on me?": the active alarms nobody has acknowledged, toned by
 * the worst of them. Nothing is said while the active list loads, so the page never claims "all clear" early.
 */
export function alarmPageStatus(
  active: readonly Alarm[] | undefined,
  { pending, failed }: { readonly pending: boolean; readonly failed: boolean },
): AlarmPageStatus | null {
  if (!active) {
    if (pending) return null;
    return failed ? { tone: 'warning', text: '活动告警暂时无法读取，无法确认是否有待处理的告警', unacknowledged: 0 } : null;
  }
  const waiting = active.filter((alarm) => !alarm.acknowledgement);
  if (waiting.length === 0) {
    return active.length === 0
      ? { tone: 'normal', text: '当前没有活动告警', unacknowledged: 0 }
      : { tone: 'normal', text: `${active.length} 条活动告警均已确认，正在跟进`, unacknowledged: 0 };
  }
  const worst = [...waiting].sort((left, right) => SEVERITY_RANK[left.currentSeverity] - SEVERITY_RANK[right.currentSeverity])[0]!;
  const critical = waiting.filter((alarm) => alarm.currentSeverity === 'CRITICAL').length;
  return {
    tone: TONE[worst.currentSeverity],
    text: `${waiting.length} 条告警未确认${critical > 0 ? `，${critical} 条紧急` : ''}`,
    unacknowledged: waiting.length,
  };
}

/** The active alarm that has waited longest without anyone acknowledging it; null when none waits. */
export function oldestUnacknowledged(active: readonly Alarm[]): Alarm | null {
  let oldest: Alarm | null = null;
  for (const alarm of active) {
    if (alarm.acknowledgement || alarm.condition !== 'ACTIVE') continue;
    if (!oldest || Date.parse(alarm.firstOccurredAt) < Date.parse(oldest.firstOccurredAt)) oldest = alarm;
  }
  return oldest;
}
