import { wallTime } from '../../lib/site-time.ts';

// Savings verification (ADR 0021): a Site's energy conservation measures, each with a baseline
// frozen at implementation and the days verified against it. mv-service owns all of it; the page
// only reads it and asks the owner to register or move a measure along.

export type MeasureKind = 'SETPOINT_RESET' | 'CONTROL_SEQUENCE' | 'EQUIPMENT_RETROFIT' | 'OPERATING_SCHEDULE' | 'OTHER';
export type MeasureStatus = 'PLANNED' | 'IMPLEMENTED' | 'ENDED';
export type BaselineModelKind = 'UNIVARIATE_COOLING' | 'BIVARIATE_COOLING_WET_BULB';

/** The fitted line energy = interceptKWh + slope × cooling (+ wetBulbSlope × wetBulb), with how well it fits. */
export interface BaselineModel {
  readonly modelKind?: BaselineModelKind;
  readonly interceptKWh: number;
  readonly slope: number;
  readonly wetBulbSlope?: number | null;
  readonly rSquared?: number | null;
  readonly meanWetBulbC?: number | null;
  readonly cvRmse: number;
  readonly nmbe: number;
}

export interface Baseline {
  readonly from: string;
  readonly to: string;
  readonly samples: number;
  readonly expectedHours: number;
  /** Absent when the period held too little data to fit a line. */
  readonly model: BaselineModel | null;
  readonly trusted: boolean;
  readonly reason?: BaselineReason;
}

export type BaselineReason = 'TOO_FEW_HOURS' | 'LOW_COVERAGE' | 'POOR_FIT';

/** Why a baseline is not trusted, in the operator's words. */
export const REASON_TEXT: Record<BaselineReason, string> = {
  TOO_FEW_HOURS: `对比基线期完整小时不足 72 小时`,
  LOW_COVERAGE: '对比基线期数据完整度低于 90%',
  POOR_FIT: '对比基线与实际用电偏差过大，请更换一段运行稳定、数据完整的时段重新计算',
};

export interface SavingsTotals {
  /** Verified days, each counted once however many measures verified it. */
  readonly days: number;
  /** Hours verified without an energy rate; their avoided cost is not counted. */
  readonly unpricedHours: number;
  readonly adjustedBaselineKWh: number;
  readonly actualKWh: number;
  readonly avoidedKWh: number;
  readonly avoidedCost: number;
  /** The plant's electricity over the verified hours, each day counted once. */
  readonly plantKWh: number;
}

export interface VerifiedDay {
  readonly day: string;
  readonly expectedHours: number;
  readonly hours: number;
  readonly unpricedHours: number;
  readonly adjustedBaselineKWh: number;
  readonly actualKWh: number;
  readonly avoidedKWh: number;
  readonly avoidedCost: number;
  readonly plantKWh: number;
  readonly meanWetBulbC?: number | null;
  readonly meanDryBulbC?: number | null;
  readonly meanLoadRatio?: number | null;
  readonly aiClosedLoopShare?: number | null;
}

export interface Measure {
  readonly id: string;
  readonly siteId: string;
  readonly name: string;
  readonly kind: MeasureKind;
  readonly description: string;
  readonly evidence: string;
  /** The executed command the measure came from, when it came from one. */
  readonly evidenceCommandId: string | null;
  /** The machine whose sub-meter bounds the measure (IPMVP Option B); null is the plant's total meter (Option C). */
  readonly boundaryDeviceId: string | null;
  readonly status: MeasureStatus;
  readonly plannedAt: string;
  readonly implementedAt: string | null;
  readonly endedAt: string | null;
  readonly investmentCny: number | null;
  readonly expectedAnnualKWh: number | null;
  readonly baseline: Baseline | null;
  readonly totals: SavingsTotals;
  readonly days?: readonly VerifiedDay[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type DemandBillingMode = 'NONE' | 'MONTHLY_MAX_KW' | 'TOU_PERIOD_MAX_KW';

export const DEMAND_BILLING_MODE_LABEL: Readonly<Record<DemandBillingMode, string>> = {
  NONE: '不计需量费',
  MONTHLY_MAX_KW: '按月最大需量',
  TOU_PERIOD_MAX_KW: '分时时段最大需量',
};

export interface DemandSavingsSummary {
  readonly monthCount: number;
  readonly avoidedDemandKw: number;
  readonly avoidedDemandCostCny: number;
  readonly verifiedShavingCommands: number;
}

export interface MonthlyDemandSaving {
  readonly tenantId?: string;
  readonly siteId?: string;
  readonly billingMonth: string;
  readonly billingMode: DemandBillingMode;
  readonly counterfactualPeakKw: number;
  readonly targetCeilingKw: number;
  readonly actualBilledPeakKw: number;
  readonly avoidedDemandKw: number;
  readonly demandRatePerKw: number;
  readonly avoidedDemandCostCny: number;
  readonly verifiedShavingCommands: number;
  readonly verifiedAt: string;
}

export interface SavingsSummary {
  readonly from: string;
  readonly to: string;
  readonly totals: SavingsTotals;
  readonly demandSavings?: DemandSavingsSummary;
}

export function hasDemandSavings(summary: Pick<SavingsSummary, 'demandSavings'> | undefined | null): boolean {
  return Boolean(summary?.demandSavings && summary.demandSavings.monthCount > 0);
}

/** Totals verified demand-charge savings rows across all returned months without touching energy-only Totals. */
export function sumDemandMonths(months: readonly MonthlyDemandSaving[]): DemandSavingsSummary | null {
  if (months.length === 0) return null;
  let avoidedDemandKw = 0;
  let avoidedDemandCostCny = 0;
  let verifiedShavingCommands = 0;
  for (const row of months) {
    avoidedDemandKw += Number.isFinite(row.avoidedDemandKw) ? Math.max(0, row.avoidedDemandKw) : 0;
    avoidedDemandCostCny += Number.isFinite(row.avoidedDemandCostCny) ? Math.max(0, row.avoidedDemandCostCny) : 0;
    verifiedShavingCommands += Number.isFinite(row.verifiedShavingCommands) ? Math.max(0, row.verifiedShavingCommands) : 0;
  }
  return {
    monthCount: months.length,
    avoidedDemandKw: Math.round(avoidedDemandKw * 100) / 100,
    avoidedDemandCostCny: Math.round(avoidedDemandCostCny * 100) / 100,
    verifiedShavingCommands,
  };
}

export const KIND_LABEL: Record<MeasureKind, string> = {
  SETPOINT_RESET: '设定值优化',
  CONTROL_SEQUENCE: '控制策略',
  EQUIPMENT_RETROFIT: '设备改造',
  OPERATING_SCHEDULE: '运行时间表',
  OTHER: '其他',
};

export const STATUS_LABEL: Record<MeasureStatus, string> = { PLANNED: '计划中', IMPLEMENTED: '已实施', ENDED: '已结束' };

// ASHRAE Guideline 14 for hourly models, and the data a baseline needs before it is fitted.
export const LIMITS = { cvRmse: 0.3, nmbe: 0.1, minimumHours: 72, minimumCoverage: 0.9, rSquared: 0.75 } as const;

export interface FitCheck {
  readonly label: string;
  readonly value: string;
  readonly limit: string;
  /** Null when there is no model to judge. */
  readonly pass: boolean | null;
}

const percent = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;

/** The checks a frozen baseline is judged by, in the order an engineer reads them. */
export function fitChecks(baseline: Pick<Baseline, 'samples' | 'expectedHours' | 'model'>): readonly FitCheck[] {
  const coverage = baseline.expectedHours > 0 ? baseline.samples / baseline.expectedHours : 0;
  const model = baseline.model;
  const checks: FitCheck[] = [
    {
      label: '数据完整度',
      value: `${baseline.samples} / ${baseline.expectedHours}（${percent(coverage, 0)}）`,
      limit: `≥ ${LIMITS.minimumHours} 小时且覆盖 ≥ ${percent(LIMITS.minimumCoverage, 0)}`,
      pass: baseline.samples >= LIMITS.minimumHours && coverage >= LIMITS.minimumCoverage,
    },
    {
      label: '预测误差', value: model ? percent(model.cvRmse) : '未计算', limit: `≤ ${percent(LIMITS.cvRmse, 0)}`,
      pass: model ? model.cvRmse <= LIMITS.cvRmse : null,
    },
    {
      label: '总体偏差', value: model ? percent(model.nmbe) : '未计算', limit: `±${percent(LIMITS.nmbe, 0)} 以内`,
      pass: model ? Math.abs(model.nmbe) <= LIMITS.nmbe : null,
    },
  ];
  if (model?.rSquared != null && Number.isFinite(model.rSquared)) {
    checks.push({
      label: '相关程度',
      value: model.rSquared.toFixed(3),
      limit: `≥ ${LIMITS.rSquared.toFixed(2)}`,
      pass: model.rSquared >= LIMITS.rSquared,
    });
  }
  return checks;
}

export type MeasureAction = 'implement' | 'refit' | 'end';

/** What can still be done to a measure: only a baseline that failed is refitted, and only before any day is published. */
export function measureActions(measure: Pick<Measure, 'status' | 'totals' | 'baseline'>): readonly MeasureAction[] {
  switch (measure.status) {
    case 'PLANNED':
      return ['implement'];
    case 'IMPLEMENTED':
      return measure.totals.days === 0 && !measure.baseline?.trusted ? ['refit', 'end'] : ['end'];
    case 'ENDED':
      return [];
  }
}

export interface DayRow {
  readonly day: string;
  readonly label: string;
  readonly adjusted: number;
  readonly actual: number;
  readonly avoided: number;
  readonly coverage: number;
  readonly meanWetBulbC?: number | null;
  readonly meanDryBulbC?: number | null;
  readonly meanLoadRatio?: number | null;
  readonly aiClosedLoopShare?: number | null;
}

/** Verified days oldest first, as the chart and the day table read them. */
export function dayRows(days: readonly VerifiedDay[]): readonly DayRow[] {
  return [...days].sort((left, right) => left.day.localeCompare(right.day)).map((day) => ({
    day: day.day,
    label: `${Number(day.day.slice(5, 7))}/${Number(day.day.slice(8, 10))}`,
    adjusted: day.adjustedBaselineKWh,
    actual: day.actualKWh,
    avoided: day.avoidedKWh,
    coverage: day.expectedHours > 0 ? day.hours / day.expectedHours : 0,
    meanWetBulbC: day.meanWetBulbC ?? null,
    meanDryBulbC: day.meanDryBulbC ?? null,
    meanLoadRatio: day.meanLoadRatio ?? null,
    aiClosedLoopShare: day.aiClosedLoopShare ?? null,
  }));
}

/** How the avoided cost was priced: energy rates only, and which hours had none. */
export function costBasis(totals: Pick<SavingsTotals, 'unpricedHours'>): string {
  return totals.unpricedHours > 0
    ? `${totals.unpricedHours} 小时无电价，未计入；不含需量电费`
    : '按逐时分时电度电价，不含需量电费';
}

/** A measure's avoided energy as a share of what its own boundary would have used without it. */
export function savingsRate(totals: Pick<SavingsTotals, 'avoidedKWh' | 'adjustedBaselineKWh'>): number | null {
  return totals.adjustedBaselineKWh > 0 ? totals.avoidedKWh / totals.adjustedBaselineKWh : null;
}

/**
 * A Site's avoided energy as a share of what the whole plant would have used over the verified
 * hours, its electricity plus what it avoided: measures on several machines add up on this basis.
 */
export function siteSavingsRate(totals: Pick<SavingsTotals, 'avoidedKWh' | 'plantKWh'>): number | null {
  const without = totals.plantKWh + totals.avoidedKWh;
  return without > 0 ? totals.avoidedKWh / without : null;
}

/** The measurement boundary in the operator's words (计量电表): the plant's total meter or one machine's own meter. */
export function boundaryLabel(boundaryDeviceId: string | null, names: ReadonlyMap<string, string> | null): string {
  if (boundaryDeviceId === null) return '冷站总电表';
  const name = names?.get(boundaryDeviceId);
  return name ? `${name} 电表` : '设备电表';
}

/** The IPMVP option a boundary makes a measure. */
export const ipmvpOption = (boundaryDeviceId: string | null) => (boundaryDeviceId === null ? 'IPMVP 选项 C' : 'IPMVP 选项 B');

const pad = (value: number) => String(value).padStart(2, '0');

/** The Site-local month so far, as the YYYY-MM-DD bounds the summary takes. */
export function monthToDate(now: Date, timeZone: string): { readonly from: string; readonly to: string } {
  const today = wallTime(now, timeZone);
  return { from: `${today.year}-${pad(today.month)}-01`, to: `${today.year}-${pad(today.month)}-${pad(today.day)}` };
}

/** An instant as a datetime-local value on the Site's clock. */
export function siteInputValue(instant: Date, timeZone: string): string {
  const shown = wallTime(instant, timeZone);
  return `${shown.year}-${pad(shown.month)}-${pad(shown.day)}T${pad(shown.hour)}:${pad(shown.minute)}`;
}

/** A datetime-local value read on the Site's clock, whatever the browser's own zone. */
export function instantFromSiteInput(value: string, timeZone: string): Date {
  const [date, time] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // The zone's offset is read at the instant first guessed, then at the one it gives, so a time
  // after a daylight-saving change takes the offset in force then.
  const offsetAt = (instant: number) => {
    const shown = wallTime(new Date(instant), timeZone);
    return Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - instant;
  };
  const first = wall - offsetAt(wall);
  return new Date(wall - offsetAt(first));
}

/** An implemented measure is counted only on a reliable baseline; that is the one thing on this page an operator fixes. */
export const needsBaseline = (measure: Pick<Measure, 'status' | 'baseline'>) => measure.status === 'IMPLEMENTED' && !measure.baseline?.trusted;

const LIST_RANK = (measure: Pick<Measure, 'status' | 'baseline'>) =>
  needsBaseline(measure) ? 0 : measure.status === 'IMPLEMENTED' ? 1 : measure.status === 'PLANNED' ? 2 : 3;

/** The list order: measures waiting on a baseline first, then counting, planned and ended, newest first within each. */
export function sortMeasures<T extends Pick<Measure, 'status' | 'baseline' | 'plannedAt'>>(measures: readonly T[]): T[] {
  return [...measures].sort((left, right) => LIST_RANK(left) - LIST_RANK(right) || right.plannedAt.localeCompare(left.plannedAt));
}

/** What a measure saved inside one Site-local date range, from its published days. */
export function savedBetween(days: readonly Pick<VerifiedDay, 'day' | 'avoidedKWh' | 'avoidedCost'>[], from: string, to: string): { readonly kwh: number; readonly cost: number; readonly days: number } {
  const inside = days.filter((day) => day.day >= from && day.day <= to);
  return { kwh: inside.reduce((sum, day) => sum + day.avoidedKWh, 0), cost: inside.reduce((sum, day) => sum + day.avoidedCost, 0), days: inside.length };
}

/** The money a measure has saved, added up day by day, oldest first: the card's trend line. */
export function cumulativeCost(days: readonly Pick<VerifiedDay, 'day' | 'avoidedCost'>[]): number[] {
  let total = 0;
  return [...days].sort((left, right) => left.day.localeCompare(right.day)).map((day) => (total += day.avoidedCost));
}

/** Saved energy against what was expected over the same counted days; null without an expectation or a counted day. */
export function expectationRatio(measure: Pick<Measure, 'expectedAnnualKWh' | 'totals'>): number | null {
  const expected = measure.expectedAnnualKWh;
  if (expected === null || expected <= 0 || measure.totals.days === 0) return null;
  return measure.totals.avoidedKWh / (expected * measure.totals.days / 365);
}

export interface Payback {
  readonly share: number;
  readonly saved: number;
  readonly investment: number;
  /** Whole months still to go at the pace so far; 0 once paid back, null when nothing has been saved yet. */
  readonly monthsLeft: number | null;
}

/** How far the money saved has paid back what the measure cost; null when no investment was entered. */
export function payback(measure: Pick<Measure, 'investmentCny' | 'totals'>): Payback | null {
  const investment = measure.investmentCny;
  if (investment === null || investment <= 0) return null;
  const saved = Math.max(0, measure.totals.avoidedCost);
  const perDay = measure.totals.days > 0 ? saved / measure.totals.days : 0;
  const monthsLeft = saved >= investment ? 0 : perDay > 0 ? Math.ceil((investment - saved) / perDay / 30) : null;
  return { share: Math.min(1, saved / investment), saved, investment, monthsLeft };
}
