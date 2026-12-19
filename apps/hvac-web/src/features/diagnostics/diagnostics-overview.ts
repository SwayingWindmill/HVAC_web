import type { Finding } from './diagnostics-model.ts';

// What the diagnosis page says about each rule at a glance: is it within its threshold now, how long it
// sat below it today, and on which of the last days it recorded a finding. Pure, so it is unit-tested.

const DAY_MS = 86_400_000;

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
/** The Site's calendar day as YYYY-MM-DD. */
export function dayKey(value: string | number, timeZone: string): string {
  let format = dayFormatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(timeZone, format);
  }
  return format.format(new Date(value));
}

const shortDate = (key: string) => `${key.slice(5, 7)}/${key.slice(8, 10)}`;

export interface FindingDay {
  readonly key: string;
  readonly label: string;
  readonly findings: Finding[];
}

/** Findings by the Site's calendar day, in the order given (newest first), labelled 今天 / 昨天 / MM/DD. */
export function groupByDay(findings: readonly Finding[], timeZone: string, now: number): FindingDay[] {
  const today = dayKey(now, timeZone);
  const yesterday = dayKey(now - DAY_MS, timeZone);
  const groups: FindingDay[] = [];
  for (const finding of findings) {
    const key = dayKey(finding.evaluationTo, timeZone);
    let group = groups.find((candidate) => candidate.key === key);
    if (!group) {
      group = { key, label: key === today ? '今天' : key === yesterday ? '昨天' : shortDate(key), findings: [] };
      groups.push(group);
    }
    group.findings.push(finding);
  }
  return groups;
}

export interface DayCell {
  readonly key: string;
  /** 今天, or MM/DD. */
  readonly label: string;
  readonly count: number;
}

/** The last `days` Site calendar days, oldest first, with how many findings each recorded. */
export function lastDays(findings: readonly Finding[], now: number, timeZone: string, days = 7): DayCell[] {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    const key = dayKey(finding.evaluationTo, timeZone);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from({ length: days }, (_, index) => {
    const key = dayKey(now - (days - 1 - index) * DAY_MS, timeZone);
    return { key, label: index === days - 1 ? '今天' : shortDate(key), count: counts.get(key) ?? 0 };
  });
}

/** Where a rule stands now: within its threshold, past it, or unknown for want of a reading or a threshold. */
export type RuleState = 'normal' | 'off' | 'unknown';

/** The loop's delta-T is off when it sits below the rule's minimum. */
export function lowDeltaTState(live: number | null, threshold: number | null): RuleState {
  if (live === null || threshold === null) return 'unknown';
  return live < threshold ? 'off' : 'normal';
}

/**
 * The meter check runs once a day over the day before, so it has no live value: it is off while its last
 * run (today or yesterday) recorded a finding, and unknown when the 7-day window has no findings at all
 * because missing check records cannot prove the meters match.
 */
export function dailyCheckState(days: readonly DayCell[]): RuleState {
  if (days.slice(-2).some((day) => day.count > 0)) return 'off';
  if (!days.some((day) => day.count > 0)) return 'unknown';
  return 'normal';
}

/** Minutes of quarter-hour averages below the threshold. */
export function minutesBelow(points: readonly { readonly average: number }[], threshold: number): number {
  return points.filter((point) => point.average < threshold).length * 15;
}

/** "45 分钟", "2 小时 15 分钟". */
export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`;
}

export interface OutcomeSummary {
  readonly status: 'FINDING' | 'ONGOING' | 'CLEAR' | 'NOT_OPERATING';
  readonly observedValue: number;
  readonly rule: { readonly windowMinutes: number; readonly minimumDeltaTC: number; readonly operatingGates: { readonly minimumOperatingShare: number } };
  readonly window: { readonly operatingMinutes: number };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** The sentence a manual run leaves on the rule card, in the operator's words. */
export function outcomeSentence({ status, observedValue, rule, window }: OutcomeSummary): string {
  const ran = `最近 ${rule.windowMinutes} 分钟里冷站运行 ${window.operatingMinutes} 分钟`;
  if (status === 'NOT_OPERATING') return `${ran}，不足 ${percent(rule.operatingGates.minimumOperatingShare)}，不判断温差。`;
  const verdict = status === 'FINDING'
    ? `低于阈值 ${rule.minimumDeltaTC} K，已记为诊断结论。`
    : status === 'ONGOING'
      ? `仍低于阈值 ${rule.minimumDeltaTC} K，问题仍在持续，24 小时内不重复记录。`
      : `不低于阈值 ${rule.minimumDeltaTC} K。`;
  return `${ran}，温差 ${observedValue.toFixed(1)} K，${verdict}`;
}
