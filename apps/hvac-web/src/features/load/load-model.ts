import type { SiteTariff } from '../../api/generated/platformGateway.gen';
import { formatDecimal, formatTime } from '../../lib/operator-format.ts';
import { siteMidnight, wallTime } from '../../lib/site-time.ts';
import type { CandidateCitation } from '../control/command-api.ts';
import { daySchedule, periodAt, type PeriodCode } from '../tariff/tariff-model.ts';
import type { QuarterHour } from './demand-model.ts';
import type { LoadForecastPoint } from './forecast-model.ts';

// The plant's load on one clock: metered quarter-hours up to now and the forecast after it, today
// and tomorrow on the Site's calendar. Load is the quarter-hour average active power, the same
// figure a demand charge is billed on.

const QUARTER_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;

export interface LoadDays {
  readonly yesterday: number;
  readonly today: number;
  readonly tomorrow: number;
  /** The midnight that ends tomorrow. */
  readonly end: number;
}

export function loadDays(now: Date, timeZone: string): LoadDays {
  const local = wallTime(now, timeZone);
  const midnight = (offset: number) => siteMidnight(local.year, local.month, local.day + offset, timeZone).getTime();
  return { yesterday: midnight(-1), today: midnight(0), tomorrow: midnight(1), end: midnight(2) };
}

/** The quarter-hour nearest an instant; forecast points start at the forecast origin, which is not on one. */
export function nearestQuarter(at: string): number {
  return Math.round(Date.parse(at) / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
}

export interface LoadCurveRow {
  readonly at: number;
  /** Metered load; the quarter-hour still running shows what it has averaged so far. */
  readonly actualKW: number | null;
  /** The same quarter-hour of yesterday, drawn under today only. */
  readonly previousKW: number | null;
  readonly forecastKW: number | null;
  /** Lower and upper bound; null where the point has no band. */
  readonly band: readonly [number, number] | null;
}

/** Every quarter-hour of today and tomorrow, with the forecast points on the same grid. */
export function loadCurveRows(quarters: readonly QuarterHour[], forecast: readonly LoadForecastPoint[], days: LoadDays): LoadCurveRow[] {
  const actual = new Map(quarters.map((quarter) => [Date.parse(quarter.start), quarter.demandKW]));
  const ahead = new Map(forecast.map((point) => [Date.parse(point.at), point]));
  const dayLength = days.today - days.yesterday;
  const rows: LoadCurveRow[] = [];
  for (let at = days.today; at < days.end; at += QUARTER_HOUR_MS) {
    const point = ahead.get(at);
    rows.push({
      at,
      actualKW: actual.get(at) ?? null,
      previousKW: at < days.tomorrow ? actual.get(at - dayLength) ?? null : null,
      forecastKW: point?.loadKW ?? null,
      band: point && point.lowerKW !== null && point.upperKW !== null ? [point.lowerKW, point.upperKW] : null,
    });
  }
  return rows;
}

/** The hour's highest complete quarter-hour; null when it has none. */
export function meteredHourPeak(quarters: readonly QuarterHour[], hourStart: number): number | null {
  let peak: number | null = null;
  for (const quarter of quarters) {
    const at = Date.parse(quarter.start);
    if (quarter.complete && at >= hourStart && at < hourStart + HOUR_MS && (peak === null || quarter.demandKW > peak)) peak = quarter.demandKW;
  }
  return peak;
}

/** The highest-priced periods of the Tariff, the ones worth moving load out of. */
const EXPENSIVE: readonly PeriodCode[] = ['SUPER_PEAK', 'PEAK'];

/** Today's and tomorrow's peak-priced spans as instants, shaded on the curve. */
export function expensiveSpans(tariff: SiteTariff, days: LoadDays, timeZone: string): { from: number; to: number; code: PeriodCode }[] {
  return [days.today, days.tomorrow].flatMap((midnight) => daySchedule(tariff, new Date(midnight + HOUR_MS * 12), timeZone)
    .filter((period) => EXPENSIVE.includes(period.periodCode))
    .map((period) => ({ from: midnight + period.startMinute * 60_000, to: midnight + period.endMinute * 60_000, code: period.periodCode })));
}

/** One forecast hour, read at its highest quarter-hour: the figure the month's highest is set by. */
export interface OutlookHour {
  readonly day: 'today' | 'tomorrow';
  /** Site-local wall clock, e.g. "14:00–15:00". */
  readonly span: string;
  /** The hour's highest forecast quarter-hour and its band. */
  readonly at: string;
  readonly loadKW: number;
  readonly lowerKW: number | null;
  readonly upperKW: number | null;
  readonly period: PeriodCode | null;
  /** The period carries a demand rate, so a new highest in it raises the demand charge. */
  readonly billed: boolean;
  /** The same hour a day earlier, metered, at its highest quarter-hour. */
  readonly previousKW: number | null;
}

/** The rest of today and tomorrow hour by hour, each at its highest forecast quarter-hour. */
export function outlookHours(
  points: readonly LoadForecastPoint[],
  quarters: readonly QuarterHour[],
  days: LoadDays,
  tariff: SiteTariff | undefined,
  timeZone: string,
): OutlookHour[] {
  const hourOf = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' });
  const dayLength = days.today - days.yesterday;
  const groups: { key: string; hour: number; points: LoadForecastPoint[] }[] = [];
  for (const point of points) {
    const at = Date.parse(point.at);
    if (at < days.today || at >= days.end) continue;
    const hour = Number(hourOf.format(new Date(at)));
    const key = `${at >= days.tomorrow ? 1 : 0}-${hour}`;
    const last = groups.at(-1);
    if (last?.key === key) last.points.push(point);
    else groups.push({ key, hour, points: [point] });
  }
  const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
  return groups.map(({ hour, points: inHour }) => {
    const highest = inHour.reduce((best, point) => (point.loadKW > best.loadKW ? point : best));
    const at = Date.parse(highest.at);
    const period = tariff ? periodAt(tariff, new Date(at), timeZone) : null;
    return {
      day: at >= days.tomorrow ? 'tomorrow' : 'today',
      span: `${clock(hour)}–${clock(hour + 1)}`,
      at: highest.at,
      loadKW: highest.loadKW,
      lowerKW: highest.lowerKW,
      upperKW: highest.upperKW,
      period: period?.periodCode ?? null,
      billed: period !== null && period.demandRatePerKW > 0,
      previousKW: meteredHourPeak(quarters, Math.floor(at / HOUR_MS) * HOUR_MS - dayLength),
    };
  });
}

/** A forecast hour that reaches this share of the month's highest is listed as close to it. */
export const NEAR_PEAK_SHARE = 0.95;

export interface DemandOutlook {
  /**
   * Hours forecast to reach {@link NEAR_PEAK_SHARE} of the month's highest, highest first. The forecast, not
   * its upper bound: a wide band would list nearly every hour.
   */
  readonly near: readonly OutlookHour[];
  /** The highest hour forecast above the month's highest; with a demand Tariff, only billed hours count. */
  readonly over: OutlookHour | null;
  /** The highest hour that counts, above the line or not. */
  readonly highest: OutlookHour | null;
}

/**
 * Whether the rest of today and tomorrow are forecast to pass the demand ceiling. When a site
 * demand policy supplies a positive `effectiveCeilingKW`, it governs warnings and breaches;
 * otherwise the month's highest metered quarter-hour is used. Where the Tariff bills demand,
 * only hours in a billed period count: a new peak elsewhere costs nothing.
 */
export function demandOutlook(
  hours: readonly OutlookHour[],
  monthPeakKW: number,
  demandBilled: boolean,
  effectiveCeilingKW?: number,
): DemandOutlook {
  const ceilingKW =
    effectiveCeilingKW !== undefined && Number.isFinite(effectiveCeilingKW) && effectiveCeilingKW > 0
      ? effectiveCeilingKW
      : monthPeakKW;
  const counted = demandBilled ? hours.filter((hour) => hour.billed) : hours;
  const highest = counted.reduce<OutlookHour | null>((best, hour) => (!best || hour.loadKW > best.loadKW ? hour : best), null);
  return {
    near: hours.filter((hour) => hour.loadKW >= ceilingKW * NEAR_PEAK_SHARE).sort((left, right) => right.loadKW - left.loadKW),
    over: highest && highest.loadKW > ceilingKW ? highest : null,
    highest,
  };
}

/** Whether any period of the Tariff carries a demand rate. */
export function billsDemand(tariff: SiteTariff | undefined): boolean {
  return Boolean(tariff?.periods.some((period) => period.demandRatePerKW > 0));
}

export type DemandShavingStatus =
  | 'DISABLED'
  | 'NORMAL'
  | 'FORECAST_WARNING'
  | 'FORECAST_BREACH'
  | 'LIVE_SURGE_IMMINENT'
  | 'INSUFFICIENT_DATA';

export type DemandShavingActionKind =
  | 'STAGGER_CHILLER_START'
  | 'DEMAND_STAGE_CAP'
  | 'DEMAND_SETPOINT_TRIM';

export interface DemandForecastAlert {
  readonly forecastFor: string;
  readonly loadKw: number;
  readonly severity: string;
  readonly excessKw: number;
  readonly marginalDemandRatePerKw: number;
}

export interface DemandShavingAction {
  readonly kind: DemandShavingActionKind;
  readonly tier: number;
  readonly targetAssetId?: string;
  readonly targetAssetCode?: string;
  readonly targetAssetName?: string;
  readonly suggestedCapability?: string;
  readonly suggestedCommandPointId?: string;
  readonly holdUntil?: string;
  readonly setpointDeltaC?: number;
  readonly targetSupplyTempC?: number;
  readonly powerReductionKw: number;
  readonly estimatedPeakReductionKw: number;
  readonly avoidedMonthlyDemandChargeCny: number;
  readonly vfdTrimRecommended?: boolean;
  readonly rationale: string;
}

export interface DemandShavingEvaluation {
  readonly id?: string;
  readonly tenantId: string;
  readonly siteId: string;
  readonly evaluatedAt: string;
  readonly status: DemandShavingStatus;
  readonly billingMode: 'NONE' | 'MONTHLY_MAX_KW' | 'TOU_PERIOD_MAX_KW';
  readonly effectiveCeilingKw: number;
  readonly warningThresholdKw: number;
  readonly monthMeteredPeakKw: number;
  readonly currentBucketStart?: string;
  readonly elapsedMinutes?: number;
  readonly elapsedAvgKw?: number;
  readonly livePowerKw?: number;
  readonly projectedDemandKw?: number;
  readonly requiredReductionKw: number;
  readonly marginalDemandRatePerKw: number;
  readonly actuationTier: 'READ_ONLY' | 'RELAY_STAGING_ONLY' | 'CONTINUOUS_MODULATION';
  readonly suppressedReason?: string;
  readonly forecastAlerts: readonly DemandForecastAlert[];
  readonly actions: readonly DemandShavingAction[];
}

export const DEMAND_STATUS_LABEL: Readonly<Record<DemandShavingStatus, string>> = {
  DISABLED: '未启用',
  NORMAL: '运行平稳',
  FORECAST_WARNING: '预测接近上限',
  FORECAST_BREACH: '预测预计超限',
  LIVE_SURGE_IMMINENT: '当前窗口超限风险',
  INSUFFICIENT_DATA: '数据不足',
};

export const DEMAND_ACTION_LABEL: Readonly<Record<DemandShavingActionKind, string>> = {
  STAGGER_CHILLER_START: '错峰启动冷机',
  DEMAND_SETPOINT_TRIM: '微调供水温度',
  DEMAND_STAGE_CAP: '冷机减台限功率',
};

export const DEMAND_SUPPRESSED_LABEL: Readonly<Record<string, string>> = {
  LOCAL_MANUAL: '当前处于就地手动模式，暂不提供一键下发',
  REMOTE_MANUAL: '当前处于远程手动模式，请确认现场条件后操作',
  SHUTDOWN: '冷站当前处于停机状态，暂不执行削峰指令',
};

/** Headroom (kW) between the projected or elapsed demand and the effective ceiling; negative means over ceiling. */
export function demandHeadroomKW(evaluation: Pick<DemandShavingEvaluation, 'effectiveCeilingKw' | 'projectedDemandKw' | 'elapsedAvgKw'>): number | null {
  if (!Number.isFinite(evaluation.effectiveCeilingKw) || evaluation.effectiveCeilingKw <= 0) return null;
  const reference = evaluation.projectedDemandKw ?? evaluation.elapsedAvgKw;
  if (reference === undefined || !Number.isFinite(reference)) return null;
  return evaluation.effectiveCeilingKw - reference;
}

/** Policy ceiling used by the load curve/outlook when enabled and positive; otherwise undefined. */
export function activeDemandCeilingKW(
  policy: { readonly enabled: boolean; readonly billingMode: string; readonly targetDemandKW: number; readonly contractDemandKW: number | null } | null | undefined,
  monthPeakKW: number,
): number | undefined {
  if (!policy || !policy.enabled || policy.billingMode === 'NONE') return undefined;
  const target = Number.isFinite(policy.targetDemandKW) && policy.targetDemandKW > 0 ? policy.targetDemandKW : 0;
  const peak = Number.isFinite(monthPeakKW) && monthPeakKW > 0 ? monthPeakKW : 0;
  let ceiling = Math.max(target, peak);
  if (policy.contractDemandKW !== null && Number.isFinite(policy.contractDemandKW) && policy.contractDemandKW > 0) {
    ceiling = Math.min(ceiling, policy.contractDemandKW);
  }
  return ceiling > 0 ? ceiling : undefined;
}

function clipRunes(value: string, maxRunes: number): string {
  const trimmed = value.trim();
  const chars = [...trimmed];
  return chars.length <= maxRunes ? trimmed : chars.slice(0, maxRunes).join('');
}

/** Builds the backend M&V adoption citation attached to a confirmed demand-shaving command. */
export function demandShavingCandidateCitation({
  action,
  assetId,
  assetName,
  evaluatedAt,
  evaluationId,
  timeZone,
}: {
  readonly action: DemandShavingAction;
  readonly assetId: string;
  readonly assetName: string;
  readonly evaluatedAt: string;
  readonly evaluationId?: string;
  readonly timeZone: string;
}): CandidateCitation | null {
  const evalRef = evaluationId?.trim() || evaluatedAt;
  const clock = formatTime(evaluatedAt, timeZone).slice(-5);
  const kwText = formatDecimal(action.powerReductionKw, 1);
  if (action.kind === 'DEMAND_STAGE_CAP') {
    return {
      source: 'DEMAND_SHAVING',
      referenceId: clipRunes(`${evalRef}:DEMAND_STAGE_CAP:${assetId}`, 200),
      name: clipRunes(`需量削峰限功率 · 停运 ${assetName}`, 100),
      kind: 'CONTROL_SEQUENCE',
      description: clipRunes(`按 ${clock} 需量削峰建议停运 ${assetName}，预计压降功率 ${kwText} kW，指令执行成功后自动生成措施`, 2000),
      evidence: clipRunes(`${clock} 需量削峰评估`, 200),
    };
  }
  if (action.kind === 'DEMAND_SETPOINT_TRIM' && action.targetSupplyTempC !== undefined && Number.isFinite(action.targetSupplyTempC)) {
    const tempText = formatDecimal(action.targetSupplyTempC, 1);
    return {
      source: 'DEMAND_SHAVING',
      referenceId: clipRunes(`${evalRef}:DEMAND_SETPOINT_TRIM:${assetId}`, 200),
      name: clipRunes(`需量削峰供水温度上调至 ${tempText} °C`, 100),
      kind: 'SETPOINT_RESET',
      description: clipRunes(`按 ${clock} 需量削峰建议将冷冻水供水温度微调至 ${tempText} °C，预计压降功率 ${kwText} kW，指令执行成功后自动生成措施`, 2000),
      evidence: clipRunes(`${clock} 需量削峰评估`, 200),
    };
  }
  return null;
}
