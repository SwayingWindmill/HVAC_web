import type { SiteTariff } from '../../api/generated/platformGateway.gen';
import { siteMidnight, wallTime } from '../../lib/site-time.ts';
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
 * Whether the rest of today and tomorrow are forecast to set a new highest for the month. Where the
 * Tariff bills demand, only hours in a billed period count: a new highest elsewhere costs nothing.
 */
export function demandOutlook(hours: readonly OutlookHour[], monthPeakKW: number, demandBilled: boolean): DemandOutlook {
  const counted = demandBilled ? hours.filter((hour) => hour.billed) : hours;
  const highest = counted.reduce<OutlookHour | null>((best, hour) => (!best || hour.loadKW > best.loadKW ? hour : best), null);
  return {
    near: hours.filter((hour) => hour.loadKW >= monthPeakKW * NEAR_PEAK_SHARE).sort((left, right) => right.loadKW - left.loadKW),
    over: highest && highest.loadKW > monthPeakKW ? highest : null,
    highest,
  };
}

/** Whether any period of the Tariff carries a demand rate. */
export function billsDemand(tariff: SiteTariff | undefined): boolean {
  return Boolean(tariff?.periods.some((period) => period.demandRatePerKW > 0));
}
