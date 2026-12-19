import assert from 'node:assert/strict';
import test from 'node:test';
import { demandSummary, demandWindows, quarterHours } from '../apps/hvac-web/src/features/load/demand-model.ts';
import { forecastBetween, forecastPeak, hourlyForecast, parseLoadForecast } from '../apps/hvac-web/src/features/load/forecast-model.ts';
import { activeDemandCeilingKW, billsDemand, demandHeadroomKW, demandOutlook, demandShavingCandidateCitation, expensiveSpans, loadCurveRows, loadDays, meteredHourPeak, nearestQuarter, outlookHours } from '../apps/hvac-web/src/features/load/load-model.ts';

type QuarterBucket = Parameters<typeof quarterHours>[0][number];
type ForecastResponse = Parameters<typeof parseLoadForecast>[0];
type TariffConfig = Parameters<typeof expensiveSpans>[0];
type DayType = 'WEEKDAY' | 'WEEKEND';
type PeriodCode = 'PEAK' | 'FLAT' | 'VALLEY';

const zone = 'Asia/Shanghai';
const bucket = (start: string, average: number, minutes = 15): QuarterBucket => ({
  telemetryKey: 'active_power',
  pointId: 'p',
  pointRevision: 1,
  pointType: 'TELEMETRY',
  unit: 'kW',
  periodStart: start,
  periodEnd: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
  quality: {},
  completeness: 1,
  gauge: { average, minimum: average, maximum: average, first: average, last: average, sampleCount: 90 },
} as QuarterBucket);

const origin = '2026-10-11T04:07:00Z';
const point = (minutes: number, value: number, band = 10, quality = 'VALID') => ({
  forecast_for: new Date(Date.parse(origin) + minutes * 60_000).toISOString(),
  value,
  lower_bound: quality === 'VALID' ? value - band : null,
  upper_bound: quality === 'VALID' ? value + band : null,
  unit: 'kW',
  quality,
});
const response = (points: Array<ReturnType<typeof point>>): ForecastResponse => ({
  snapshot: { forecastOrigin: origin, quality: points[0]?.quality ?? 'VALID', resultCount: points.length },
  points,
} as ForecastResponse);

// Peak 08:00–11:00 Site time, the only period with a demand rate.
const slices: ReadonlyArray<[PeriodCode, number, number]> = [
  ['VALLEY', 0, 360],
  ['FLAT', 360, 480],
  ['PEAK', 480, 660],
  ['FLAT', 660, 1320],
  ['VALLEY', 1320, 1440],
];
const rates: Record<PeriodCode, [number, number]> = { PEAK: [1.2, 38], FLAT: [0.72, 0], VALLEY: [0.32, 0] };
const tariff = {
  siteId: '01990000-5000-7000-8000-000000000001',
  displayName: '两部制分时电价',
  version: 1,
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  timezone: zone,
  currency: 'CNY',
  periods: (['WEEKDAY', 'WEEKEND'] as DayType[]).flatMap((dayType) => slices.map(([periodCode, startMinute, endMinute]) => ({
    periodCode,
    dayType,
    startMinute,
    endMinute,
    energyRatePerKWh: rates[periodCode][0],
    demandRatePerKW: rates[periodCode][1],
  }))),
} as TariffConfig;

test('the month and yesterday are read in chunks the history owner accepts', () => {
  // 22:00 on 11 October, Site time.
  const windows = demandWindows(new Date('2026-10-11T14:00:00Z'), zone);
  assert.deepEqual(windows.map((window) => [window.from.toISOString(), window.to.toISOString()]), [
    ['2026-09-30T16:00:00.000Z', '2026-10-10T16:00:00.000Z'],
    ['2026-10-10T16:00:00.000Z', '2026-10-11T14:00:00.000Z'],
  ]);
  // On the first of the month yesterday still has to be read for the comparison.
  assert.equal(demandWindows(new Date('2026-10-01T02:00:00Z'), zone)[0].from.toISOString(), '2026-09-29T16:00:00.000Z');
});

test('the running quarter-hour is shown but never counted as a peak', () => {
  const now = new Date('2026-10-11T14:05:00Z');
  const hours = quarterHours([
    bucket('2026-10-11T13:45:00Z', 200),
    { ...bucket('2026-10-11T14:00:00Z', 900), periodEnd: now.toISOString() },
  ], now);
  assert.deepEqual(hours.map((hour) => hour.complete), [true, false]);
  const summary = demandSummary(hours, now, zone);
  assert.equal(summary.current?.demandKW, 900);
  assert.deepEqual(summary.today, { at: '2026-10-11T13:45:00.000Z', demandKW: 200 });
});

test('peaks are read per Site day, and the load factor is today\'s average over its peak', () => {
  const now = new Date('2026-10-11T14:00:00Z');
  const hours = quarterHours([
    bucket('2026-10-09T20:00:00Z', 150), // 10 Oct, Site time
    bucket('2026-10-10T03:00:00Z', 260),
    bucket('2026-10-10T16:00:00Z', 100), // 11 Oct
    bucket('2026-10-11T04:00:00Z', 300),
  ], now);
  const summary = demandSummary(hours, now, zone);
  assert.deepEqual(summary.yesterday, { at: '2026-10-10T03:00:00.000Z', demandKW: 260 });
  assert.deepEqual(summary.month, { at: '2026-10-11T04:00:00.000Z', demandKW: 300 });
  assert.equal(summary.todayLoadFactor, 200 / 300);
  assert.deepEqual(summary.dailyPeaks.map((day) => [day.day, day.peak?.demandKW]), [['2026-10-10', 260], ['2026-10-11', 300]]);
});

test('a published forecast reads as quarter-hour load with its band, highest point first found', () => {
  const forecast = parseLoadForecast(response([point(30, 240), point(15, 200), point(45, 240, 0, 'FALLBACK')]));
  assert.equal(forecast.origin, origin);
  assert.deepEqual(forecast.points.map((item) => [item.at, item.loadKW, item.lowerKW, item.upperKW]), [
    ['2026-10-11T04:22:00.000Z', 200, 190, 210],
    ['2026-10-11T04:37:00.000Z', 240, 230, 250],
    ['2026-10-11T04:52:00.000Z', 240, null, null],
  ]);
  assert.deepEqual(forecastPeak(forecast.points), { at: '2026-10-11T04:37:00.000Z', loadKW: 240 });
  assert.equal(forecastPeak([]), null);
  assert.deepEqual(forecastBetween(forecast, Date.parse('2026-10-11T04:30:00Z'), Date.parse('2026-10-11T04:52:00Z')).map((item) => item.loadKW), [240]);
});

test('the forecast reads hour by hour in Site-local time, with a band only where every point has one', () => {
  // 04:22Z, 04:37Z and 04:52Z fall in the 12:00 hour in Shanghai; 05:07Z starts 13:00.
  const forecast = parseLoadForecast(response([point(15, 200), point(30, 240), point(45, 220), point(60, 100, 0, 'FALLBACK')]));
  assert.deepEqual(hourlyForecast(forecast.points, zone), [
    { label: '12:00', start: '2026-10-11T04:22:00.000Z', loadKW: 220, lowerKW: 210, upperKW: 230 },
    { label: '13:00', start: '2026-10-11T05:07:00.000Z', loadKW: 100, lowerKW: null, upperKW: null },
  ]);
});

test('forecast instants are read at the nearest quarter-hour', () => {
  assert.equal(new Date(nearestQuarter('2026-10-12T00:07:13Z')).toISOString(), '2026-10-12T00:00:00.000Z');
  assert.equal(new Date(nearestQuarter('2026-10-12T00:08:00Z')).toISOString(), '2026-10-12T00:15:00.000Z');
});

test('today and tomorrow share one quarter-hour grid: metered load, yesterday under today, and the forecast with its band', () => {
  // 12:00 on 11 October, Site time.
  const now = new Date('2026-10-11T04:00:00Z');
  const days = loadDays(now, zone);
  assert.deepEqual([days.yesterday, days.today, days.tomorrow, days.end].map((at) => new Date(at).toISOString()), [
    '2026-10-09T16:00:00.000Z', '2026-10-10T16:00:00.000Z', '2026-10-11T16:00:00.000Z', '2026-10-12T16:00:00.000Z',
  ]);
  const quarters = quarterHours([bucket('2026-10-09T16:15:00Z', 150), bucket('2026-10-10T16:15:00Z', 180)], now);
  const ahead = [{ at: '2026-10-11T16:30:00.000Z', loadKW: 210, lowerKW: 200, upperKW: 220, quality: 'VALID' as const }];
  const rows = loadCurveRows(quarters, ahead, days);
  assert.equal(rows.length, 192);
  assert.deepEqual(rows[1], { at: Date.parse('2026-10-10T16:15:00Z'), actualKW: 180, previousKW: 150, forecastKW: null, band: null });
  // Tomorrow has no yesterday line: today's own curve is beside it.
  assert.deepEqual(rows[98], { at: Date.parse('2026-10-11T16:30:00Z'), actualKW: null, previousKW: null, forecastKW: 210, band: [200, 220] });
});

test('a metered hour reads at its highest complete quarter-hour', () => {
  const now = new Date('2026-10-11T04:40:00Z');
  const quarters = quarterHours([
    bucket('2026-10-11T04:00:00Z', 100), bucket('2026-10-11T04:15:00Z', 200),
    { ...bucket('2026-10-11T04:30:00Z', 900), periodEnd: now.toISOString() },
  ], now);
  assert.equal(meteredHourPeak(quarters, Date.parse('2026-10-11T04:00:00Z')), 200);
  assert.equal(meteredHourPeak(quarters, Date.parse('2026-10-11T05:00:00Z')), null);
});

test('peak-priced hours are shaded on both days', () => {
  const days = loadDays(new Date('2026-10-11T04:00:00Z'), zone);
  assert.deepEqual(expensiveSpans(tariff, days, zone).map((span) => [new Date(span.from).toISOString(), new Date(span.to).toISOString(), span.code]), [
    ['2026-10-11T00:00:00.000Z', '2026-10-11T03:00:00.000Z', 'PEAK'],
    ['2026-10-12T00:00:00.000Z', '2026-10-12T03:00:00.000Z', 'PEAK'],
  ]);
  assert.equal(billsDemand(tariff), true);
  assert.equal(billsDemand(undefined), false);
});

const forecastAt = (at: string, loadKW: number, band: number | null = 10) => ({
  at, loadKW, lowerKW: band === null ? null : loadKW - band, upperKW: band === null ? null : loadKW + band, quality: 'VALID' as const,
});

test('the outlook reads each forecast hour at its highest quarter-hour, with its price period and the metered hour a day earlier', () => {
  // 12:00 on 11 October, Site time.
  const now = new Date('2026-10-11T04:00:00Z');
  const days = loadDays(now, zone);
  // Tomorrow's 09:00 hour a day earlier is 01:00Z on 11 October.
  const quarters = quarterHours([bucket('2026-10-11T01:00:00Z', 230), bucket('2026-10-11T01:15:00Z', 260)], now);
  const hours = outlookHours([
    forecastAt('2026-10-11T05:00:00Z', 180), forecastAt('2026-10-11T05:15:00Z', 190, null),
    forecastAt('2026-10-12T01:00:00Z', 240), forecastAt('2026-10-12T01:30:00Z', 270),
    forecastAt('2026-10-13T01:00:00Z', 999), // after tomorrow: off the page
  ], quarters, days, tariff, zone);
  assert.deepEqual(hours.map((hour) => [hour.day, hour.span, hour.loadKW, hour.upperKW, hour.period, hour.billed, hour.previousKW]), [
    ['today', '13:00–14:00', 190, null, 'FLAT', false, null],
    ['tomorrow', '09:00–10:00', 270, 280, 'PEAK', true, 260],
  ]);
});

test('a new highest counts only in billed periods when the Tariff bills demand, and near hours are listed highest first by their forecast', () => {
  const hour = (span: string, loadKW: number, upperKW: number | null, billed: boolean) => ({
    day: 'tomorrow' as const, span, at: span, loadKW, lowerKW: null, upperKW, period: billed ? 'PEAK' as const : 'FLAT' as const, billed, previousKW: null,
  });
  const hours = [hour('08:00–09:00', 230, 260, true), hour('09:00–10:00', 238, 244, true), hour('14:00–15:00', 260, 270, false)];
  const billed = demandOutlook(hours, 250, true);
  assert.equal(billed.over, null);
  assert.equal(billed.highest?.span, '09:00–10:00');
  // 0.95 × 250 = 237.5: the 09:00 hour's forecast reaches it; 08:00 reaches it only with its band.
  assert.deepEqual(billed.near.map((item) => item.span), ['14:00–15:00', '09:00–10:00']);
  assert.equal(demandOutlook(hours, 250, false).over?.span, '14:00–15:00');
  assert.equal(demandOutlook([], 250, true).highest, null);
});

test('effectiveCeilingKW overrides monthPeakKW when positive, and policy/headroom helpers guard disabled or missing data', () => {
  const hour = (span: string, loadKW: number, billed = true) => ({
    day: 'today' as const, span, at: span, loadKW, lowerKW: null, upperKW: null, period: billed ? 'PEAK' as const : 'FLAT' as const, billed, previousKW: null,
  });
  const hours = [hour('10:00–11:00', 220), hour('14:00–15:00', 240)];
  // Below month peak 250, but above effective policy ceiling 230.
  assert.equal(demandOutlook(hours, 250, true, 230).over?.span, '14:00–15:00');
  assert.deepEqual(demandOutlook(hours, 250, true, 230).near.map((item) => item.span), ['14:00–15:00', '10:00–11:00']);
  // Zero/undefined falls back to monthPeakKW.
  assert.equal(demandOutlook(hours, 250, true, 0).over, null);
  assert.equal(demandOutlook(hours, 250, true, undefined).over, null);

  assert.equal(activeDemandCeilingKW(null, 250), undefined);
  assert.equal(activeDemandCeilingKW({ enabled: false, billingMode: 'MONTHLY_MAX_KW', targetDemandKW: 300, contractDemandKW: 400 }, 250), undefined);
  assert.equal(activeDemandCeilingKW({ enabled: true, billingMode: 'MONTHLY_MAX_KW', targetDemandKW: 300, contractDemandKW: 280 }, 250), 280);
  assert.equal(activeDemandCeilingKW({ enabled: true, billingMode: 'MONTHLY_MAX_KW', targetDemandKW: 220, contractDemandKW: 400 }, 250), 250);

  assert.equal(demandHeadroomKW({ effectiveCeilingKw: 500, projectedDemandKw: 520, elapsedAvgKw: 480 }), -20);
  assert.equal(demandHeadroomKW({ effectiveCeilingKw: 500, elapsedAvgKw: 460 }), 40);
  assert.equal(demandHeadroomKW({ effectiveCeilingKw: 0, projectedDemandKw: 460 }), null);
});

test('demandShavingCandidateCitation builds bounded DEMAND_SHAVING citations without boundaryDeviceId', () => {
  const stage = demandShavingCandidateCitation({
    action: {
      kind: 'DEMAND_STAGE_CAP',
      tier: 1,
      powerReductionKw: 120.4,
      estimatedPeakReductionKw: 95,
      avoidedMonthlyDemandChargeCny: 3800,
      rationale: 'stop lag chiller',
    },
    assetId: 'asset-ch-2',
    assetName: '2# 离心冷机'.repeat(20),
    evaluatedAt: '2026-10-11T06:15:00Z',
    evaluationId: 'eval-uuid-1',
    timeZone: zone,
  });
  assert.equal(stage?.source, 'DEMAND_SHAVING');
  assert.equal(stage?.kind, 'CONTROL_SEQUENCE');
  assert.equal(stage?.referenceId, 'eval-uuid-1:DEMAND_STAGE_CAP:asset-ch-2');
  assert.ok(stage && [...stage.name].length <= 100);
  assert.ok(stage && [...stage.evidence!].length <= 200);
  assert.ok(stage && [...stage.description!].length <= 2000);
  assert.equal(stage?.boundaryDeviceId, undefined);

  const trim = demandShavingCandidateCitation({
    action: {
      kind: 'DEMAND_SETPOINT_TRIM',
      tier: 2,
      targetSupplyTempC: 8.5,
      powerReductionKw: 45.2,
      estimatedPeakReductionKw: 40,
      avoidedMonthlyDemandChargeCny: 1600,
      rationale: 'trim setpoint',
    },
    assetId: 'asset-ch-1',
    assetName: '1# 冷机',
    evaluatedAt: '2026-10-11T06:15:00Z',
    timeZone: zone,
  });
  assert.equal(trim?.source, 'DEMAND_SHAVING');
  assert.equal(trim?.kind, 'SETPOINT_RESET');
  assert.equal(trim?.referenceId, '2026-10-11T06:15:00Z:DEMAND_SETPOINT_TRIM:asset-ch-1');
  assert.match(trim?.name ?? '', /8\.5 °C/);
  assert.equal(trim?.boundaryDeviceId, undefined);

  const stagger = demandShavingCandidateCitation({
    action: {
      kind: 'STAGGER_CHILLER_START',
      tier: 0,
      powerReductionKw: 0,
      estimatedPeakReductionKw: 0,
      avoidedMonthlyDemandChargeCny: 0,
      rationale: 'hold start',
    },
    assetId: 'asset-ch-3',
    assetName: '3# 冷机',
    evaluatedAt: '2026-10-11T06:15:00Z',
    timeZone: zone,
  });
  assert.equal(stagger, null);
});
