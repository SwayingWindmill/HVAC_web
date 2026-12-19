import { formatDecimal } from '../../../lib/operator-format.ts';
import { wallTime } from '../../../lib/site-time.ts';
import type { TrendGranularity } from './timeline.ts';
import {
  OUTSIDE_MIN_MINUTES,
  SETPOINT_TOLERANCE_CELSIUS,
  JUMP_MIN_RATIO,
  MIN_COVERAGE_RATIO,
  type Reading,
  type ReadingGroupId,
  type ReadingsModel,
} from './trends-model.ts';

export const GRANULARITY_LABELS: Readonly<Record<TrendGranularity, string>> = {
  MINUTE: '每 1 分钟',
  FIVE_MINUTE: '每 5 分钟',
  QUARTER_HOUR: '每 15 分钟',
  HOUR: '每 1 小时',
  DAY: '每天',
};

export const GROUP_TITLES: Readonly<Record<Exclude<ReadingGroupId, 'related'>, string>> = {
  outside: '超出正常范围',
  state: '启停变化',
  jump: '明显变化',
  missing: '缺数据',
  steady: '其余读数',
};

/** Shown in the ⓘ beside each group title: the rule that put a reading there. */
export const GROUP_RULES: Readonly<Record<Exclude<ReadingGroupId, 'related'>, string>> = {
  outside: `读数平均值在正常范围外累计 ${OUTSIDE_MIN_MINUTES} 分钟以上。正常范围在「系统与设备」里设置；没有设置时，供水温度按设定值上下 ${SETPOINT_TOLERANCE_CELSIUS} °C 判断。`,
  state: '这段时间运行状态有变化，或出现过故障。只要时段内出现过故障，这一格就画成故障。',
  jump: `没有正常范围的读数，相邻两个时段的变化超过平时水平的 ${Math.round(JUMP_MIN_RATIO * 100)}%。`,
  missing: `有读数的时段少于 ${Math.round(MIN_COVERAGE_RATIO * 100)}%。`,
  steady: '不满足上面任何一条。没有设置正常范围的读数，右侧给出这段时间的最低到最高值。',
};

export function relatedTitle(source: 'alarm' | 'diagnostic' | undefined, presetTitle: string | null): string {
  if (source === 'alarm') return '告警相关读数';
  if (source === 'diagnostic') return '诊断相关读数';
  if (presetTitle) return presetTitle;
  return '指定读数';
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes - hours * 60);
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Clock time; with the date in front when the window spans more than one day. */
export function formatAt(ms: number, timezone: string, withDate: boolean): string {
  const w = wallTime(new Date(ms), timezone);
  const clock = `${pad2(w.hour)}:${pad2(w.minute)}`;
  return withDate ? `${pad2(w.month)}-${pad2(w.day)} ${clock}` : clock;
}

export function formatValue(value: number | null, precision: number): string {
  return value === null ? '—' : formatDecimal(value, precision);
}

export type VerdictTone = 'warn' | 'fault' | 'muted' | 'plain';

export interface Verdict {
  readonly text: string;
  readonly tone: VerdictTone;
}

/** The right-hand column: why this reading sits in its group, in a few words. */
export function readingVerdict(reading: Reading, slotCount: number, timezone: string, withDate: boolean): Verdict {
  const coverage = slotCount > 0 ? reading.validSlots / slotCount : 0;
  if (reading.validSlots === 0) return { text: '这段时间无数据', tone: 'muted' };
  if (reading.kind === 'gauge') {
    const { point } = reading;
    if (reading.outside) {
      const { outside } = reading;
      const side = outside.direction === 'below' ? '低于' : outside.direction === 'above' ? '高于' : '超出';
      const basis = reading.limits?.basis === 'setpoint' ? '设定值' : '正常';
      const peakWord = outside.direction === 'below' ? '最低' : '最高';
      return {
        text: `${side}${basis} ${formatDuration(outside.minutes)} · ${peakWord} ${formatDecimal(outside.peak.value, point.precision)}`,
        tone: 'warn',
      };
    }
    if (reading.jump) {
      const pct = Math.round(Math.abs(reading.jump.ratio) * 100);
      return { text: `${formatAt(reading.jump.atMs, timezone, withDate)} ${reading.jump.ratio < 0 ? '下降' : '上升'} ${pct}%`, tone: 'plain' };
    }
    if (coverage < MIN_COVERAGE_RATIO) return { text: `缺 ${reading.gapCount} 段 · 有数据 ${Math.round(coverage * 100)}%`, tone: 'muted' };
    if (reading.limits) return { text: '在正常范围内', tone: 'muted' };
    // No range to judge against: give the spread so the row still says something.
    const low = Math.min(...reading.values.map((value, i) => reading.lower[i] ?? value).filter((value): value is number => value !== null));
    const high = Math.max(...reading.values.map((value, i) => reading.upper[i] ?? value).filter((value): value is number => value !== null));
    const unit = point.unit ? ` ${point.unit}` : '';
    return {
      text: low === high ? `一直 ${formatDecimal(low, point.precision)}${unit}` : `${formatDecimal(low, point.precision)} – ${formatDecimal(high, point.precision)}${unit}`,
      tone: 'muted',
    };
  }
  if (reading.hasFault) {
    const firstFault = reading.transitions.find((move) => move.to.kind === 'FAULT');
    return { text: firstFault ? `${formatAt(firstFault.atMs, timezone, withDate)} ${firstFault.from.label} → 故障` : '这段时间一直故障', tone: 'fault' };
  }
  if (reading.transitions.length > 0) {
    const first = reading.transitions[0]!;
    const more = reading.transitions.length > 1 ? ` 等 ${reading.transitions.length} 次` : '';
    return { text: `${formatAt(first.atMs, timezone, withDate)} ${first.from.label} → ${first.to.label}${more}`, tone: 'plain' };
  }
  if (coverage < MIN_COVERAGE_RATIO) return { text: `缺 ${reading.gapCount} 段 · 有数据 ${Math.round(coverage * 100)}%`, tone: 'muted' };
  return { text: reading.latest ? `一直${reading.latest.label}` : '无变化', tone: 'muted' };
}

export interface PageStatus {
  readonly tone: 'normal' | 'major' | 'minor';
  readonly text: string;
}

/** The one-line answer under the title. */
export function readingsStatus(model: ReadingsModel): PageStatus {
  const rows = model.groups.flatMap((group) => group.rows);
  const outside = rows.filter((row) => row.kind === 'gauge' && row.outside).length;
  const faults = rows.filter((row) => row.kind === 'state' && row.hasFault).length;
  const missing = rows.filter((row) => row.validSlots < model.slots.length * MIN_COVERAGE_RATIO).length;
  const ranged = rows.filter((row) => row.kind === 'gauge' && row.limits).length;
  const parts: string[] = [];
  if (outside > 0) parts.push(`${outside} 个读数超出正常范围`);
  if (faults > 0) parts.push(`${faults} 台设备出现故障`);
  if (parts.length > 0) {
    if (missing > 0) parts.push(`${missing} 个读数缺数据`);
    return { tone: 'major', text: parts.join(' · ') };
  }
  if (missing > 0) return { tone: 'minor', text: `${missing} 个读数缺数据，其余未见异常` };
  if (ranged === 0) return { tone: 'normal', text: '没有读数设置正常范围，请按曲线判断' };
  return { tone: 'normal', text: `设置了正常范围的 ${ranged} 个读数都在范围内` };
}

export type TrendsStatusTone = 'normal' | 'critical' | 'major' | 'minor' | 'warning' | 'info';

export interface CombinedTrendsStatus {
  readonly tone: TrendsStatusTone;
  readonly text: string;
  readonly topAlarmId?: string;
}

export interface TrendsStatusAlarm {
  readonly alarmId: string;
  readonly title: string;
  readonly condition: 'ACTIVE' | 'CLEARED';
  readonly currentSeverity: 'CRITICAL' | 'MAJOR' | 'MINOR' | 'WARNING' | 'INFO';
  readonly lastOccurredAt?: string;
}

const ALARM_STATUS_TONE: Readonly<Record<TrendsStatusAlarm['currentSeverity'], Exclude<TrendsStatusTone, 'normal'>>> = {
  CRITICAL: 'critical',
  MAJOR: 'major',
  MINOR: 'minor',
  WARNING: 'warning',
  INFO: 'info',
};

const ALARM_SEVERITY_PRIORITY: Readonly<Record<TrendsStatusAlarm['currentSeverity'], number>> = {
  CRITICAL: 0,
  MAJOR: 1,
  MINOR: 2,
  WARNING: 3,
  INFO: 4,
};

const TONE_PRIORITY: Readonly<Record<TrendsStatusTone, number>> = {
  critical: 0,
  major: 1,
  minor: 2,
  warning: 3,
  info: 4,
  normal: 5,
};

/** Merge reading range verdicts with active or overlapping alarms so alarms take precedence in the page status row. */
export function combineTrendsStatus(
  readings: PageStatus | null,
  alarms: readonly TrendsStatusAlarm[],
): CombinedTrendsStatus | undefined {
  if (alarms.length === 0) return readings ?? undefined;
  const sorted = [...alarms].sort((left, right) => {
    if (left.condition !== right.condition) return left.condition === 'ACTIVE' ? -1 : 1;
    const sevDiff = ALARM_SEVERITY_PRIORITY[left.currentSeverity] - ALARM_SEVERITY_PRIORITY[right.currentSeverity];
    if (sevDiff !== 0) return sevDiff;
    return Date.parse(right.lastOccurredAt ?? '') - Date.parse(left.lastOccurredAt ?? '');
  });
  const top = sorted[0]!;
  const activeCount = sorted.filter((alarm) => alarm.condition === 'ACTIVE').length;
  const alarmTone = ALARM_STATUS_TONE[top.currentSeverity];
  const alarmSummary = activeCount > 0
    ? activeCount > 1
      ? `当前有 ${activeCount} 条活动告警（含 ${top.title}）`
      : `活动告警：${top.title}`
    : sorted.length > 1
      ? `窗内有 ${sorted.length} 条告警（含 ${top.title}）`
      : `窗内告警：${top.title}`;
  const tone = readings && TONE_PRIORITY[readings.tone] < TONE_PRIORITY[alarmTone] ? readings.tone : alarmTone;
  const text = readings ? `${alarmSummary} · ${readings.text}` : alarmSummary;
  return { tone, text, topAlarmId: top.alarmId };
}
