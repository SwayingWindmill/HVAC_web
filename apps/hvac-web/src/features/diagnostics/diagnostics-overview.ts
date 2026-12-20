import type { BypassMixingDetail, Finding } from './diagnostics-model.ts';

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

export interface BypassMixingOutcomeSummary {
  readonly status: 'FINDING' | 'ONGOING' | 'CLEAR' | 'NOT_OPERATING' | 'NOT_APPLICABLE';
  readonly reason?: string;
  readonly rule: {
    readonly windowMinutes: number;
    readonly operatingGates: { readonly minimumOperatingShare: number };
    readonly parameters: { readonly minimumBypassRatio: number };
  };
  readonly window: { readonly operatingMinutes: number };
  readonly unisolatedBranchCount: number;
  readonly detail: BypassMixingDetail | null;
}

/** Pill state for the bypass-mixing card: prefers the latest manual evaluation, otherwise reflects whether a 7-day finding exists. */
export function bypassMixingState(
  latest: Finding | undefined,
  outcome: Pick<BypassMixingOutcomeSummary, 'status'> | null = null,
): RuleState {
  if (outcome) {
    switch (outcome.status) {
      case 'FINDING':
      case 'ONGOING':
        return 'off';
      case 'CLEAR':
        return 'normal';
      case 'NOT_OPERATING':
      case 'NOT_APPLICABLE':
        return 'unknown';
      default: {
        const _exhaustive: never = outcome.status;
        return _exhaustive;
      }
    }
  }
  return latest ? 'off' : 'unknown';
}

/** The sentence a manual bypass-mixing evaluation leaves on its rule card, with no internal codes exposed. */
export function bypassMixingOutcomeSentence({ status, reason, rule, window, detail }: BypassMixingOutcomeSummary): string {
  const threshold = percent(rule.parameters.minimumBypassRatio);
  switch (status) {
    case 'NOT_APPLICABLE': {
      switch (reason) {
        case 'INSUFFICIENT_UNISOLATED_PARALLEL_CHILLERS':
          return '未隔离并行冷机不足 2 台，暂不适用本规则。';
        case 'MISSING_LOOP_TEMPERATURES':
          return '缺少总管供回水温度测点，暂无法评估停机支路混水。';
        case 'MISSING_EVAP_LEAVING_TEMP':
          return '缺少运行冷机出水温度测点，暂无法评估停机支路混水。';
        case 'CHILLER_STATE_UNKNOWN':
          return '部分冷机运行状态不明，暂无法评估停机支路混水。';
        case 'MISSING_BYPASS_EVIDENCE':
          return '近期缺少有效的供回水或冷机出水温度记录，暂无法评估停机支路混水。';
        case 'INVALID_WINDOW':
          return '诊断窗口配置异常，暂无法评估停机支路混水。';
        default:
          return '当前站点暂不满足停机支路混水评估条件。';
      }
    }
    case 'NOT_OPERATING': {
      switch (reason) {
        case 'NO_PARTIAL_OPERATION':
          return `最近 ${rule.windowMinutes} 分钟内没有出现部分冷机运行、部分停机的运行状态，不判断混水。`;
        case 'INSUFFICIENT_OPERATING_SHARE':
          return `最近 ${rule.windowMinutes} 分钟里部分冷机运行 ${window.operatingMinutes} 分钟，不足 ${percent(rule.operatingGates.minimumOperatingShare)}，不判断混水。`;
        case 'OUTSIDE_SCHEDULE':
          return '当前不在站点计划运行时段，不判断停机支路混水。';
        default:
          return '当前不在适用运行时段，不判断停机支路混水。';
      }
    }
    case 'CLEAR': {
      if (reason === 'ALL_CHILLERS_RUNNING') {
        return `最近 ${rule.windowMinutes} 分钟内冷机全部处于运行状态，不存在停机支路混水风险。`;
      }
      if (detail) {
        return `最近 ${rule.windowMinutes} 分钟里部分运行 ${window.operatingMinutes} 分钟，平均混水比例 ${detail.meanBypassRatioPct.toFixed(1)}%，未持续超出阈值 ${threshold}。`;
      }
      return `最近 ${rule.windowMinutes} 分钟评估完成，未发现停机支路明显混水。`;
    }
    case 'FINDING':
      return detail
        ? `最近 ${rule.windowMinutes} 分钟里部分运行 ${window.operatingMinutes} 分钟，平均混水比例 ${detail.meanBypassRatioPct.toFixed(1)}%，超出阈值 ${threshold}，已记为诊断结论。`
        : `最近 ${rule.windowMinutes} 分钟检测到停机支路混水超出阈值 ${threshold}，已记为诊断结论。`;
    case 'ONGOING':
      return detail
        ? `最近 ${rule.windowMinutes} 分钟里部分运行 ${window.operatingMinutes} 分钟，平均混水比例 ${detail.meanBypassRatioPct.toFixed(1)}%，仍超出阈值 ${threshold}，问题仍在持续，24 小时内不重复记录。`
        : `检测到停机支路混水仍超出阈值 ${threshold}，问题仍在持续，24 小时内不重复记录。`;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
