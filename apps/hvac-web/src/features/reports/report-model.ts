import type { Alarm, AlarmSeverity } from '../alarms/alarm-api';
import type { WorkOrder } from '../../api/work-orders';
import type { Finding } from '../diagnostics/diagnostics-model';
import { formatDecimal } from '../../lib/operator-format.ts';
import { siteMidnight, wallTime } from '../../lib/site-time.ts';

// A Site's monthly report. A closed month reads from its snapshot, kept by report-service once the
// month was over; the running month, and a closed month without one, are assembled on demand
// from the owners' records. Demand, alarms and work orders are never in a snapshot.

export interface ReportWindow {
  readonly from: Date;
  /** The month's end, or now while the month runs. */
  readonly to: Date;
  readonly complete: boolean;
  readonly previousFrom: Date;
  /** The whole month before, or its same span while this month runs. */
  readonly previousTo: Date;
  /** Calendar days in the month. */
  readonly days: number;
}

/** `month` is YYYY-MM on the Site's calendar. */
export function reportWindow(month: string, now: Date, timeZone: string): ReportWindow {
  const [year, number] = month.split('-').map(Number);
  const from = siteMidnight(year, number, 1, timeZone);
  const end = siteMidnight(year, number + 1, 1, timeZone);
  const previousFrom = siteMidnight(year, number - 1, 1, timeZone);
  const complete = end.getTime() <= now.getTime();
  const to = complete ? end : now;
  return {
    from,
    to,
    complete,
    previousFrom,
    previousTo: complete ? from : new Date(previousFrom.getTime() + (to.getTime() - from.getTime())),
    days: new Date(Date.UTC(year, number, 0)).getUTCDate(),
  };
}

/** The current Site month and the eleven before it, newest first, as YYYY-MM. */
export function recentMonths(now: Date, timeZone: string): string[] {
  const today = wallTime(now, timeZone);
  return Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(today.year, today.month - 1 - index, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

const within = (instant: string, from: Date, to: Date) => {
  const at = Date.parse(instant);
  return at >= from.getTime() && at < to.getTime();
};

export interface AlarmSummary {
  readonly raised: number;
  readonly cleared: number;
  readonly meanMinutesToClear: number | null;
  readonly bySeverity: Readonly<Record<AlarmSeverity, number>>;
}

/** Alarms raised in the window, by the severity they carry now. */
export function alarmSummary(alarms: readonly Pick<Alarm, 'firstOccurredAt' | 'currentSeverity' | 'clearedAt'>[], from: Date, to: Date): AlarmSummary {
  const raised = alarms.filter((alarm) => within(alarm.firstOccurredAt, from, to));
  const cleared = raised.filter((alarm) => alarm.clearedAt);
  const bySeverity: Record<AlarmSeverity, number> = { CRITICAL: 0, MAJOR: 0, MINOR: 0, WARNING: 0, INFO: 0 };
  for (const alarm of raised) bySeverity[alarm.currentSeverity] += 1;
  const minutes = cleared.map((alarm) => (Date.parse(alarm.clearedAt!) - Date.parse(alarm.firstOccurredAt)) / 60_000);
  return {
    raised: raised.length,
    cleared: cleared.length,
    meanMinutesToClear: minutes.length === 0 ? null : minutes.reduce((sum, value) => sum + value, 0) / minutes.length,
    bySeverity,
  };
}

/** Orders opened in the window, orders completed in it, and how many of the opened are still open. */
export function workOrderSummary(workOrders: readonly Pick<WorkOrder, 'createdAt' | 'status' | 'timeline'>[], from: Date, to: Date) {
  const opened = workOrders.filter((order) => within(order.createdAt, from, to));
  return {
    opened: opened.length,
    completed: workOrders.filter((order) => order.timeline.some((event) => event.operation === 'COMPLETE' && within(event.occurredAt, from, to))).length,
    stillOpen: opened.filter((order) => order.status !== 'COMPLETED' && order.status !== 'CANCELLED').length,
  };
}

export function findingSummary(findings: readonly Pick<Finding, 'evaluationTo' | 'findingType'>[], from: Date, to: Date) {
  const inMonth = findings.filter((finding) => within(finding.evaluationTo, from, to));
  const counts = new Map<string, number>();
  for (const finding of inMonth) counts.set(finding.findingType, (counts.get(finding.findingType) ?? 0) + 1);
  return {
    count: inMonth.length,
    byType: [...counts.entries()].sort(([, left], [, right]) => right - left).map(([findingType, count]) => ({ findingType, count })),
  };
}

export interface ReportLayeredEfficiency {
  readonly plantCOP?: number | null;
  readonly chillerCOP?: number | null;
  readonly chilledPumpWTF?: number | null;
  readonly coolingPumpWTF?: number | null;
  readonly towerPowerShare?: number | null;
}

export interface ReportMeterBalance {
  readonly status?: string | null;
  readonly siteKWh?: number | null;
  readonly submeterSumKWh?: number | null;
  readonly diffKWh?: number | null;
  readonly imbalanceRatio?: number | null;
}

export interface ReportConditionAnchors {
  readonly meanWetBulbC?: number | null;
  readonly meanDryBulbC?: number | null;
  readonly meanLoadRatio?: number | null;
  readonly aiClosedLoopShare?: number | null;
}

export interface ReportSnapshot {
  readonly schemaVersion: 1;
  readonly month: string;
  readonly timezone: string;
  readonly daysInMonth: number;
  readonly daysWithData: number;
  readonly electricityKWh: number;
  readonly crossGapElectricityKWh?: number;
  readonly coolingKWh: number;
  readonly cop: number | null;
  /** Time-of-use energy cost; null without an import Tariff or with an hour no period priced. */
  readonly energyCostCNY: number | null;
  /** Why the cost is there or not: priced, no import Tariff, or hours no period priced. */
  readonly energyCostStatus: 'PRICED' | 'NO_TARIFF' | 'UNPRICED_HOURS';
  readonly tariffPeriods: readonly { readonly code: string; readonly electricityKWh: number; readonly costCNY: number }[];
  readonly days: readonly { readonly date: string; readonly electricityKWh: number; readonly coolingKWh: number; readonly cop: number | null; readonly energyCostCNY: number | null }[];
  readonly findings: { readonly count: number; readonly byType: readonly { readonly findingType: string; readonly count: number }[] };
  /** Every measure's verified days; days and the plant's electricity count each day once. */
  readonly savings: { readonly days: number; readonly adjustedBaselineKWh: number; readonly avoidedKWh: number; readonly avoidedCost: number; readonly unpricedHours: number; readonly plantKWh: number };
  readonly layeredEfficiency?: ReportLayeredEfficiency;
  readonly meterBalance?: ReportMeterBalance;
  readonly conditionAnchors?: ReportConditionAnchors;
}

/** One kept version of a month's snapshot. */
export interface StoredReport {
  readonly id: string;
  readonly month: string;
  readonly version: number;
  readonly generatedAt: string;
  readonly report: ReportSnapshot;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const dayLabel = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);
  return `${month}/${day} ${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]}`;
};

/** Every day of the snapshot's month on the chart axis, with gaps for days without metering. */
export function snapshotDays(report: ReportSnapshot): { label: string; electricityKWh: number | null; cop: number | null }[] {
  const byDate = new Map(report.days.map((day) => [day.date, day]));
  const monthNumber = Number(report.month.slice(5, 7));
  return Array.from({ length: report.daysInMonth }, (_, index) => {
    const day = byDate.get(`${report.month}-${String(index + 1).padStart(2, '0')}`);
    return {
      label: `${monthNumber}/${index + 1}`,
      electricityKWh: day ? Math.round(day.electricityKWh) : null,
      cop: day?.cop == null ? null : Number(day.cop.toFixed(2)),
    };
  });
}

export function snapshotPeak(report: ReportSnapshot): { label: string; electricityKWh: number } | null {
  const peak = report.days.reduce<ReportSnapshot['days'][number] | null>((best, day) => (!best || day.electricityKWh > best.electricityKWh ? day : best), null);
  return peak ? { label: dayLabel(peak.date), electricityKWh: peak.electricityKWh } : null;
}

/** January to the Site's current month, or all twelve once the year is over, as YYYY-MM. */
export function yearMonths(year: number, now: Date, timeZone: string): string[] {
  const today = wallTime(now, timeZone);
  const last = year < today.year ? 12 : year === today.year ? today.month : 0;
  return Array.from({ length: last }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
}

export interface LiveMonth {
  readonly electricityKWh: number | null;
  readonly crossGapElectricityKWh?: number;
  readonly coolingKWh: number | null;
  readonly energyCost: number | null;
}

export interface YearRow {
  readonly month: string;
  /** Where the month's figures come from: its latest snapshot, the live series, or nowhere. */
  readonly source: 'snapshot' | 'live' | 'none';
  readonly version: number | null;
  readonly electricityKWh: number | null;
  readonly crossGapElectricityKWh: number;
  readonly coolingKWh: number | null;
  readonly cop: number | null;
  readonly energyCost: number | null;
  /** Days with metering, known only from a snapshot. */
  readonly daysWithData: number | null;
  readonly daysInMonth: number;
}

const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const ratioOf = (cooling: number | null, electricity: number | null) => (cooling === null || electricity === null || electricity <= 0 ? null : cooling / electricity);

export function yearRows(months: readonly string[], snapshots: readonly StoredReport[], live: ReadonlyMap<string, LiveMonth>): YearRow[] {
  const bySnapshot = new Map(snapshots.map((stored) => [stored.month, stored]));
  return months.map((month): YearRow => {
    const stored = bySnapshot.get(month);
    if (stored) {
      const report = stored.report;
      return {
        month,
        source: 'snapshot',
        version: stored.version,
        electricityKWh: report.electricityKWh,
        crossGapElectricityKWh: report.crossGapElectricityKWh ?? 0,
        coolingKWh: report.coolingKWh,
        cop: report.cop,
        energyCost: report.energyCostCNY,
        daysWithData: report.daysWithData,
        daysInMonth: report.daysInMonth,
      };
    }
    const figures = live.get(month);
    if (!figures || (figures.electricityKWh === null && figures.coolingKWh === null)) {
      return {
        month,
        source: 'none',
        version: null,
        electricityKWh: null,
        crossGapElectricityKWh: 0,
        coolingKWh: null,
        cop: null,
        energyCost: null,
        daysWithData: null,
        daysInMonth: daysIn(month),
      };
    }
    return {
      month,
      source: 'live',
      version: null,
      electricityKWh: figures.electricityKWh,
      crossGapElectricityKWh: figures.crossGapElectricityKWh ?? 0,
      coolingKWh: figures.coolingKWh,
      cop: ratioOf(figures.coolingKWh, figures.electricityKWh),
      energyCost: figures.energyCost,
      daysWithData: null,
      daysInMonth: daysIn(month),
    };
  });
}

/** The year's totals; its cost only when every month with energy has one. */
export function yearTotals(rows: readonly YearRow[]): {
  electricityKWh: number | null;
  crossGapElectricityKWh: number;
  coolingKWh: number | null;
  cop: number | null;
  energyCost: number | null;
} {
  const withData = rows.filter((row) => row.source !== 'none');
  if (withData.length === 0) {
    return { electricityKWh: null, crossGapElectricityKWh: 0, coolingKWh: null, cop: null, energyCost: null };
  }
  const electricityKWh = withData.reduce((sum, row) => sum + (row.electricityKWh ?? 0), 0);
  const crossGapElectricityKWh = withData.reduce((sum, row) => sum + row.crossGapElectricityKWh, 0);
  const coolingKWh = withData.reduce((sum, row) => sum + (row.coolingKWh ?? 0), 0);
  const priced = withData.every((row) => row.energyCost !== null || !row.electricityKWh);
  return {
    electricityKWh,
    crossGapElectricityKWh,
    coolingKWh,
    cop: ratioOf(coolingKWh, electricityKWh),
    energyCost: priced ? withData.reduce((sum, row) => sum + (row.energyCost ?? 0), 0) : null,
  };
}

/** A piece of the summary sentence; a toned piece is a change the reader should weigh. */
export interface SentencePart {
  readonly text: string;
  readonly tone?: 'better' | 'worse';
}

export interface SummaryFigures {
  readonly costCNY: { readonly current: number | null; readonly previous: number | null };
  readonly electricityKWh: { readonly current: number | null; readonly previous: number | null };
  readonly coolingKWh: { readonly current: number | null; readonly previous: number | null };
  readonly cop: { readonly current: number | null; readonly previous: number | null };
  /** What the period is compared with, e.g. "8 月" or "上月同期"; null when there is nothing to compare. */
  readonly previousLabel: string | null;
}

const changeOf = (current: number | null, previous: number | null) =>
  current === null || previous === null || previous <= 0 ? null : (current - previous) / previous;
const percent = (change: number) => `${formatDecimal(Math.abs(change) * 100, 1)}%`;
const flat = (change: number) => Math.abs(change) < 0.0005;

/**
 * The report's answer in one sentence: the cost (or, without a Tariff, the electricity) against the period before,
 * what cooling and electricity did, and where efficiency ended up. Numbers only; every change names its baseline.
 */
export function summarySentence(figures: SummaryFigures): SentencePart[] {
  const parts: SentencePart[] = [];
  // "较 8 月" but "较上月同期": a space only before a digit.
  const against = figures.previousLabel === null ? null : /^\d/.test(figures.previousLabel) ? ` ${figures.previousLabel}` : figures.previousLabel;
  const push = (text: string, tone?: SentencePart['tone']) => parts.push(tone ? { text, tone } : { text });
  const lead = figures.costCNY.current !== null
    ? { label: `电费 ¥${formatDecimal(figures.costCNY.current, 0)}`, change: changeOf(figures.costCNY.current, figures.costCNY.previous) }
    : figures.electricityKWh.current !== null
      ? { label: `空调用电 ${formatDecimal(figures.electricityKWh.current, 0)} kWh`, change: changeOf(figures.electricityKWh.current, figures.electricityKWh.previous) }
      : null;
  if (lead === null) return [{ text: '该时段无计量数据。' }];

  push(lead.label);
  if (against && lead.change !== null) {
    if (flat(lead.change)) push(`，与${against}持平`);
    else {
      push(`，较${against}`);
      push(`${lead.change < 0 ? '减少' : '增加'} ${percent(lead.change)}`, lead.change < 0 ? 'better' : 'worse');
    }
  }

  const cooling = changeOf(figures.coolingKWh.current, figures.coolingKWh.previous);
  const electricity = changeOf(figures.electricityKWh.current, figures.electricityKWh.previous);
  if (against && cooling !== null && electricity !== null && figures.costCNY.current !== null) {
    push(`；供冷${flat(cooling) ? '持平' : `${cooling < 0 ? '减少' : '增加'} ${percent(cooling)}`}，用电`);
    if (flat(electricity)) push('持平');
    else push(`${electricity < 0 ? '减少' : '增加'} ${percent(electricity)}`, electricity < 0 ? 'better' : 'worse');
  }

  const cop = figures.cop.current;
  if (cop !== null) {
    const copChange = changeOf(cop, figures.cop.previous);
    if (against && copChange !== null && !flat(copChange)) {
      push('；综合能效');
      push(`${copChange > 0 ? '提升至' : '降至'} ${formatDecimal(cop, 2)}`, copChange > 0 ? 'better' : 'worse');
    } else push(`；综合能效 ${formatDecimal(cop, 2)}`);
  }
  push('。');
  return parts;
}

export interface CalendarDay {
  readonly day: number;
  readonly weekday: string;
  readonly electricityKWh: number | null;
  readonly cop: number | null;
}

/** A month laid out as a Monday-first calendar: how many blank cells lead, then every day with its figures. */
export function monthCalendar(month: string, days: readonly { readonly electricityKWh: number | null; readonly cop: number | null }[]): { leading: number; days: CalendarDay[] } {
  const [year, number] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, number - 1, 1)).getUTCDay();
  return {
    leading: (first + 6) % 7,
    days: Array.from({ length: daysIn(month) }, (_, index) => ({
      day: index + 1,
      weekday: WEEKDAYS[(first + index) % 7],
      electricityKWh: days[index]?.electricityKWh ?? null,
      cop: days[index]?.cop ?? null,
    })),
  };
}
