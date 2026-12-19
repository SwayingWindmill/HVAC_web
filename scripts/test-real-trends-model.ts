import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveTelemetryPointLabel } from '../apps/hvac-web/src/domain/centralPlantTelemetry.ts';
import type { SiteAssetModel } from '../apps/hvac-web/src/api/generated/platformGateway.gen.ts';
import type { DeviceHistoryAggregateBucket } from '../apps/hvac-web/src/api/generated/s2Telemetry.gen.ts';
import {
  buildTimeSlots,
  fillGaugeSlots,
  fillScalarSlots,
} from '../apps/hvac-web/src/features/operations/trends/timeline.ts';
import {
  MAX_TREND_POINTS,
  buildTrendCatalog,
  MIN_COVERAGE_RATIO,
  buildReadingsModel,
  deriveBuiltInPresets,
  readingValueAt,
  resolveTrendWindow,
  slotIndexAt,
} from '../apps/hvac-web/src/features/operations/trends/trends-model.ts';
import { gapRuns, linePath } from '../apps/hvac-web/src/features/operations/trends/trends-geometry.ts';
import { resolveNavigatorSpan, selectionToWindow, shiftWindow } from '../apps/hvac-web/src/features/operations/trends/trends-navigator.ts';
import { combineTrendsStatus, readingVerdict, readingsStatus } from '../apps/hvac-web/src/features/operations/trends/trends-presentation.ts';
import {
  buildAlarmTrendSearch,
  buildFindingTrendSearch,
  buildTrendOverlays,
} from '../apps/hvac-web/src/features/operations/trends/trends-overlays.ts';

const centralPlantModel = JSON.parse(
  readFileSync(new URL('../apps/hvac-web/e2e/fixtures/asset-model.json', import.meta.url), 'utf8'),
) as SiteAssetModel;

test('buildTimeSlots generates contiguous slots for MINUTE, FIVE_MINUTE, QUARTER_HOUR, HOUR and site-local DAY', () => {
  const minuteSlots = buildTimeSlots({
    fromMs: Date.parse('2026-10-11T01:02:00Z'),
    toMs: Date.parse('2026-10-11T01:05:00Z'),
    granularity: 'MINUTE',
    timeZone: 'Asia/Shanghai',
  });
  assert.deepEqual(
    minuteSlots.map((slot) => new Date(slot.startMs).toISOString()),
    [
      '2026-10-11T01:02:00.000Z',
      '2026-10-11T01:03:00.000Z',
      '2026-10-11T01:04:00.000Z',
    ],
  );

  const fiveMinSlots = buildTimeSlots({
    fromMs: Date.parse('2026-10-11T01:00:00Z'),
    toMs: Date.parse('2026-10-11T01:15:00Z'),
    granularity: 'FIVE_MINUTE',
    timeZone: 'Asia/Shanghai',
  });
  assert.equal(fiveMinSlots.length, 3);
  assert.equal(fiveMinSlots[1].startMs - fiveMinSlots[0].startMs, 5 * 60_000);

  const quarterSlots = buildTimeSlots({
    fromMs: Date.parse('2026-10-11T01:00:00Z'),
    toMs: Date.parse('2026-10-11T02:00:00Z'),
    granularity: 'QUARTER_HOUR',
    timeZone: 'Asia/Shanghai',
  });
  assert.equal(quarterSlots.length, 4);

  const hourSlots = buildTimeSlots({
    fromMs: Date.parse('2026-10-11T00:00:00Z'),
    toMs: Date.parse('2026-10-11T03:00:00Z'),
    granularity: 'HOUR',
    timeZone: 'Asia/Shanghai',
  });
  assert.equal(hourSlots.length, 3);

  // Asia/Shanghai midnight is 16:00Z of the previous UTC day.
  const daySlots = buildTimeSlots({
    fromMs: Date.parse('2026-10-09T16:00:00Z'),
    toMs: Date.parse('2026-10-11T16:00:00Z'),
    granularity: 'DAY',
    timeZone: 'Asia/Shanghai',
  });
  assert.deepEqual(
    daySlots.map((slot) => [new Date(slot.startMs).toISOString(), new Date(slot.endMs).toISOString()]),
    [
      ['2026-10-09T16:00:00.000Z', '2026-10-10T16:00:00.000Z'],
      ['2026-10-10T16:00:00.000Z', '2026-10-11T16:00:00.000Z'],
    ],
  );
});

test('fillGaugeSlots and fillScalarSlots leave null in missing outage buckets instead of bridging or zero-filling', () => {
  const slots = buildTimeSlots({
    fromMs: Date.parse('2026-10-11T10:00:00Z'),
    toMs: Date.parse('2026-10-11T14:00:00Z'),
    granularity: 'HOUR',
    timeZone: 'Asia/Shanghai',
  });

  const gauge = fillGaugeSlots(slots, [
    { periodStart: '2026-10-11T10:00:00Z', average: 182.4, minimum: 170.0, maximum: 195.2 },
    { periodStart: '2026-10-11T13:00:00Z', average: 190.1, minimum: 185.0, maximum: 198.0 },
  ]);

  assert.deepEqual(
    gauge.map((row) => ({
      at: new Date(row.startMs).toISOString(),
      average: row.average,
      range: row.minimum !== null && row.maximum !== null ? [row.minimum, row.maximum] : null,
    })),
    [
      { at: '2026-10-11T10:00:00.000Z', average: 182.4, range: [170.0, 195.2] },
      { at: '2026-10-11T11:00:00.000Z', average: null, range: null },
      { at: '2026-10-11T12:00:00.000Z', average: null, range: null },
      { at: '2026-10-11T13:00:00.000Z', average: 190.1, range: [185.0, 198.0] },
    ],
  );

  const scalar = fillScalarSlots(slots, [
    { periodStart: '2026-10-11T10:00:00Z', value: 4.85 },
    { periodStart: '2026-10-11T13:00:00Z', value: 5.12 },
  ]);
  assert.deepEqual(scalar.map((row) => row.value), [4.85, null, null, 5.12]);
});

test('deriveBuiltInPresets adapts to Central Plant and Songyaxuan active points and flags unconnected references', () => {
  const centralCatalog = buildTrendCatalog(centralPlantModel);
  const centralPresets = deriveBuiltInPresets(centralCatalog);
  assert.equal(centralPresets.length, 4);
  assert.equal(centralPresets[0]?.id, 'plant-overview');
  assert.equal(centralPresets[0]?.title, '冷站功率与供回水');
  for (const preset of centralPresets) {
    assert.ok(preset.pointRefs.length > 0 && preset.pointRefs.length <= MAX_TREND_POINTS);
  }
  const allLabels = centralCatalog.points.map((item) => item.pointLabel);
  assert.ok(!allLabels.includes('chiller leaving chilled water temperature'));
  assert.ok(allLabels.includes('冷冻水出水温度'));

  const songyaxuanModel: SiteAssetModel = {
    ...centralPlantModel,
    telemetryPoints: centralPlantModel.telemetryPoints
      .filter((point) => point.sourceKey !== 'chwp.frequency' && point.sourceKey !== 'cwp.frequency')
      .map((point) => {
        if (point.sourceKey === 'weather.ambient_wet_bulb_temperature') {
          return { ...point, status: 'INACTIVE' as const };
        }
        if (point.sourceKey === 'chiller.run_state' || point.sourceKey === 'chwp.run_state') {
          return { ...point, pointType: 'TELEMETRY' as const, valueType: 'STRING' as const };
        }
        return point;
      }),
  };
  const songyaxuanCatalog = buildTrendCatalog(songyaxuanModel);
  const songyaxuanPresets = deriveBuiltInPresets(songyaxuanCatalog);
  const outdoorPreset = songyaxuanPresets.find((preset) => preset.id === 'outdoor-load');
  assert.ok(outdoorPreset);
  assert.ok(outdoorPreset.unconnectedLabels.includes('室外湿球温度'));
  const pumpPreset = songyaxuanPresets.find((preset) => preset.id === 'pump-hydraulics');
  assert.ok(pumpPreset);
  assert.ok(pumpPreset.unconnectedLabels.includes('水泵频率'));

  const weatherOnlyModel: SiteAssetModel = {
    ...centralPlantModel,
    telemetryPoints: centralPlantModel.telemetryPoints.filter(
      (point) => point.sourceKey === 'weather.ambient_dry_bulb_temperature',
    ),
  };
  const weatherPresets = deriveBuiltInPresets(buildTrendCatalog(weatherOnlyModel));
  assert.deepEqual(weatherPresets.map((preset) => preset.id), ['outdoor-load']);
});

test('resolveTrendWindow selects auto granularities and clamps illegal >720-bucket manual overrides', () => {
  const timezone = 'Asia/Shanghai';
  const earlyMorning = new Date('2026-10-11T17:30:00.000Z');
  const oneHour = resolveTrendWindow({ window: '1h', now: earlyMorning, timezone });
  assert.equal(oneHour.granularity, 'MINUTE');
  assert.equal(oneHour.slots.length, 60);
  assert.equal(oneHour.compareLabel, '对比昨日同时段');

  const sixHour = resolveTrendWindow({ window: '6h', now: earlyMorning, timezone });
  assert.equal(sixHour.granularity, 'FIVE_MINUTE');
  assert.equal(sixHour.slots.length, 72);

  const todayEarly = resolveTrendWindow({ window: 'today', now: earlyMorning, timezone });
  assert.equal(todayEarly.granularity, 'MINUTE');
  assert.equal(todayEarly.slots.length, 90);

  const midMorning = new Date('2026-10-11T22:00:00.000Z');
  assert.equal(resolveTrendWindow({ window: 'today', now: midMorning, timezone }).granularity, 'FIVE_MINUTE');

  const afternoon = new Date('2026-10-12T06:00:00.000Z');
  assert.equal(resolveTrendWindow({ window: 'today', now: afternoon, timezone }).granularity, 'QUARTER_HOUR');

  const sevenDays = resolveTrendWindow({ window: '7d', granularity: 'MINUTE', now: afternoon, timezone });
  assert.ok(sevenDays.slots.length <= 720);
  assert.ok(!sevenDays.allowedGranularities.includes('MINUTE'));
  assert.ok(!sevenDays.allowedGranularities.includes('FIVE_MINUTE'));
  assert.equal(sevenDays.compareLabel, '对比上周同时段');
  assert.equal(sevenDays.fromMs - sevenDays.compareFromMs, 7 * 86_400_000);

  const customCases = [
    { from: '2026-10-12T00:00:00.000Z', to: '2026-10-12T06:00:00.000Z', want: 'MINUTE', slots: 360 },
    { from: '2026-10-12T00:00:00.000Z', to: '2026-10-12T06:01:00.000Z', want: 'FIVE_MINUTE', slots: 73 },
    { from: '2026-10-12T00:00:00.000Z', to: '2026-10-13T00:00:00.000Z', want: 'FIVE_MINUTE', slots: 288 },
    { from: '2026-10-10T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z', want: 'QUARTER_HOUR', slots: 192 },
    { from: '2026-10-05T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z', want: 'HOUR', slots: 168 },
    { from: '2026-09-27T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z', want: 'HOUR', slots: 360 },
    { from: '2026-09-25T16:00:00.000Z', to: '2026-10-11T16:00:00.000Z', want: 'DAY', slots: 16 },
    { from: '2026-09-11T16:00:00.000Z', to: '2026-10-11T16:00:00.000Z', want: 'DAY', slots: 30 },
    { from: '2026-09-12T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z', want: 'DAY', slots: 31 },
  ] as const;
  for (const tc of customCases) {
    const resolved = resolveTrendWindow({
      window: 'custom',
      from: tc.from,
      to: tc.to,
      now: afternoon,
      timezone,
    });
    assert.equal(resolved.granularity, tc.want);
    assert.equal(resolved.slots.length, tc.slots);
    assert.ok(resolved.slots.length <= 360);
  }
});

const gaugeBucket = (
  point: { readonly pointCode: string; readonly pointId: string },
  startIso: string,
  minutes: number,
  avg: number,
  min = avg,
  max = avg,
): DeviceHistoryAggregateBucket => {
  const startMs = Date.parse(startIso);
  return {
    telemetryKey: point.pointCode,
    pointId: point.pointId,
    pointRevision: 1,
    pointType: 'TELEMETRY',
    unit: null,
    periodStart: new Date(startMs).toISOString(),
    periodEnd: new Date(startMs + minutes * 60_000).toISOString(),
    quality: { good: 1, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
    completeness: 1,
    gauge: { average: avg, minimum: min, maximum: max, first: avg, last: avg, sampleCount: 1 },
  };
};

const minuteIso = (minute: number) => new Date(Date.parse('2026-10-12T00:00:00.000Z') + minute * 60_000).toISOString();

test('buildReadingsModel puts linked readings first, flags readings outside their normal range, and keeps gaps as null', () => {
  const catalog = buildTrendCatalog(centralPlantModel);
  const powerPoint = catalog.points.find((point) => point.sourceKey === 'hvac_meter.active_power')!;
  const supplyTempPoint = catalog.points.find((point) => point.sourceKey === 'btu_meter.supply_water_temperature')!;
  const setpointPoint = catalog.points.find((point) => point.sourceKey === 'chiller.chilled_water_temperature_setpoint')!;
  assert.deepEqual(supplyTempPoint.normal, { min: 6, max: 9 });

  const windowState = resolveTrendWindow({
    window: 'custom',
    from: minuteIso(0),
    to: minuteIso(15),
    granularity: 'MINUTE',
    now: new Date('2026-10-12T01:00:00.000Z'),
    timezone: 'Asia/Shanghai',
  });
  assert.equal(windowState.slots.length, 15);

  // Supply water above 9 °C from minute 3 to the end: 12 minutes outside, peak 10.4 at minute 8.
  const supply = Array.from({ length: 15 }, (_, i) =>
    i < 3 ? gaugeBucket(supplyTempPoint, minuteIso(i), 1, 7) : gaugeBucket(supplyTempPoint, minuteIso(i), 1, 9.5, 9.2, i === 8 ? 10.4 : 9.8),
  );
  // Plant power only reported for the first 5 minutes.
  const power = Array.from({ length: 5 }, (_, i) => gaugeBucket(powerPoint, minuteIso(i), 1, 180));
  const buckets = new Map<string, DeviceHistoryAggregateBucket[]>();
  for (const [deviceId, list] of [[supplyTempPoint.deviceId, supply], [powerPoint.deviceId, power]] as const) {
    buckets.set(deviceId, [...(buckets.get(deviceId) ?? []), ...list]);
  }

  const model = buildReadingsModel({ catalog, window: windowState, bucketsByDevice: buckets, relatedRefs: [powerPoint.ref] });
  const rows = model.groups.flatMap((group) => group.rows);
  assert.equal(model.total, rows.length);
  assert.equal(model.groups[0]?.id, 'related');
  assert.deepEqual(model.groups[0]?.rows.map((row) => row.point.ref), [powerPoint.ref]);

  const relatedPower = model.groups[0]!.rows[0]!;
  assert.equal(relatedPower.kind, 'gauge');
  assert.equal(relatedPower.validSlots, 5);
  assert.equal(relatedPower.kind === 'gauge' ? relatedPower.values[5] : 'x', null);
  assert.equal(relatedPower.kind === 'gauge' ? relatedPower.latest : null, 180);

  const outside = model.groups.find((group) => group.id === 'outside');
  const supplyRow = outside?.rows.find((row) => row.point.ref === supplyTempPoint.ref);
  assert.ok(supplyRow && supplyRow.kind === 'gauge');
  assert.equal(supplyRow.limits?.basis, 'normal');
  assert.equal(supplyRow.outside?.minutes, 12);
  assert.equal(supplyRow.outside?.direction, 'above');
  assert.equal(supplyRow.outside?.firstAtMs, Date.parse(minuteIso(3)));
  assert.deepEqual(supplyRow.outside?.peak, { value: 10.4, atMs: Date.parse(minuteIso(8)) });

  // A setpoint paired with a measured reading is drawn inside it, not as a row of its own.
  assert.ok(!rows.some((row) => row.point.ref === setpointPoint.ref));
  // Readings that sent nothing are missing data, not steady.
  const missing = model.groups.find((group) => group.id === 'missing');
  assert.ok(missing && missing.rows.every((row) => row.validSlots < 15 * MIN_COVERAGE_RATIO));

  const status = readingsStatus(model);
  assert.equal(status.tone, 'major');
  assert.match(status.text, /^1 个读数超出正常范围/);
  assert.equal(readingVerdict(supplyRow, 15, 'Asia/Shanghai', false).tone, 'warn');
});

test('a short excursion stays below the 10-minute rule and a sharp step lands in 明显变化', () => {
  const catalog = buildTrendCatalog(centralPlantModel);
  const supplyTempPoint = catalog.points.find((point) => point.sourceKey === 'btu_meter.supply_water_temperature')!;
  const powerPoint = catalog.points.find((point) => point.sourceKey === 'hvac_meter.active_power')!;
  const windowState = resolveTrendWindow({
    window: 'custom',
    from: minuteIso(0),
    to: minuteIso(15),
    granularity: 'MINUTE',
    now: new Date('2026-10-12T01:00:00.000Z'),
    timezone: 'Asia/Shanghai',
  });
  const supply = Array.from({ length: 15 }, (_, i) => gaugeBucket(supplyTempPoint, minuteIso(i), 1, i >= 10 && i < 19 ? 9.6 : 7));
  const power = Array.from({ length: 15 }, (_, i) => gaugeBucket(powerPoint, minuteIso(i), 1, i < 7 ? 100 : 200));
  const buckets = new Map<string, DeviceHistoryAggregateBucket[]>();
  for (const [deviceId, list] of [[supplyTempPoint.deviceId, supply], [powerPoint.deviceId, power]] as const) {
    buckets.set(deviceId, [...(buckets.get(deviceId) ?? []), ...list]);
  }
  const model = buildReadingsModel({ catalog, window: windowState, bucketsByDevice: buckets });
  const groupOf = (ref: string) => model.groups.find((group) => group.rows.some((row) => row.point.ref === ref))?.id;
  assert.equal(groupOf(supplyTempPoint.ref), 'steady');
  assert.equal(groupOf(powerPoint.ref), 'jump');
  const powerRow = model.groups.flatMap((group) => group.rows).find((row) => row.point.ref === powerPoint.ref)!;
  assert.equal(powerRow.kind === 'gauge' ? powerRow.jump?.atMs : null, Date.parse(minuteIso(7)));
});

test('state readings merge runs, keep outage gaps, and show any fault sample in a slot as a fault', () => {
  const catalog = buildTrendCatalog(centralPlantModel);
  const runStatePoint = catalog.points.find((point) => point.sourceKey === 'chiller.run_state')!;
  const windowState = resolveTrendWindow({
    window: 'custom',
    from: minuteIso(0),
    to: minuteIso(5),
    granularity: 'MINUTE',
    now: new Date('2026-10-12T01:00:00.000Z'),
    timezone: 'Asia/Shanghai',
  });
  const stateBucket = (
    minute: number,
    valueType: 'STRING' | 'BOOLEAN',
    lastValue: string | boolean,
    stateCounts?: readonly { value: string; count: number }[],
  ): DeviceHistoryAggregateBucket => ({
    telemetryKey: runStatePoint.pointCode,
    pointId: runStatePoint.pointId,
    pointRevision: 1,
    pointType: 'TELEMETRY',
    unit: null,
    periodStart: minuteIso(minute),
    periodEnd: minuteIso(minute + 1),
    quality: { good: 1, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
    completeness: 1,
    state: { valueType, lastValue, sampleCount: 1, changeCount: 0, ...(stateCounts ? { stateCounts: [...stateCounts] } : {}) },
  });
  // 00 RUNNING, 01 true (merges), 02 missing, 03 STOPPED, 04 mostly running with one fault sample.
  const buckets = new Map([
    [
      runStatePoint.deviceId,
      [
        stateBucket(0, 'STRING', 'RUNNING'),
        stateBucket(1, 'BOOLEAN', true),
        stateBucket(3, 'STRING', 'STOPPED'),
        stateBucket(4, 'STRING', 'RUNNING', [
          { value: 'RUNNING', count: 4 },
          { value: 'FAULT', count: 1 },
        ]),
      ],
    ],
  ]);
  const model = buildReadingsModel({ catalog, window: windowState, bucketsByDevice: buckets });
  const reading = model.groups.flatMap((group) => group.rows).find((row) => row.point.ref === runStatePoint.ref)!;
  assert.equal(reading.kind, 'state');
  if (reading.kind !== 'state') return;
  assert.deepEqual(
    reading.segments.map((segment) => [segment.kind, (segment.startMs - Date.parse(minuteIso(0))) / 60_000, (segment.endMs - segment.startMs) / 60_000]),
    [
      ['RUNNING', 0, 2],
      ['STOPPED', 3, 1],
      ['FAULT', 4, 1],
    ],
  );
  assert.equal(reading.hasFault, true);
  assert.equal(reading.gapCount, 1);
  assert.equal(readingValueAt(reading, 2), null);
  assert.equal(slotIndexAt(model.slots, Date.parse(minuteIso(2)) + 30_000), 2);
  assert.equal(slotIndexAt(model.slots, Date.parse(minuteIso(5))), -1);
  assert.equal(model.groups.find((group) => group.rows.includes(reading))?.id, 'state');
  assert.match(readingsStatus(model).text, /1 台设备出现故障/);
});

test('linePath breaks at missing slots and the navigator snaps, clamps and stops at now', () => {
  const scale = { lo: 0, hi: 10, y: (value: number) => 10 - value };
  const path = linePath([1, 2, null, 4, 5], scale);
  assert.equal(path.match(/M/g)?.length, 2);
  assert.deepEqual(gapRuns([true, false, false, true, false]), [
    [1 / 5, 3 / 5],
    [4 / 5, 1],
  ]);

  const nowMs = Date.parse('2026-10-12T10:07:00.000Z');
  const window = { fromMs: Date.parse('2026-10-12T04:00:00.000Z'), toMs: Date.parse('2026-10-12T10:00:00.000Z') };
  const span = resolveNavigatorSpan(window, nowMs);
  assert.equal(span.toMs - span.fromMs, 86_400_000);
  assert.ok(span.fromMs <= window.fromMs && span.toMs >= window.toMs && span.toMs <= nowMs + 15 * 60_000);

  const tiny = selectionToWindow(span, 0.5, 0.5001, nowMs);
  assert.equal(tiny.toMs - tiny.fromMs, 15 * 60_000);
  assert.equal(tiny.fromMs % (5 * 60_000), 0);
  const pastNow = selectionToWindow(span, 0.9, 1, nowMs);
  assert.ok(pastNow.toMs <= nowMs);

  assert.deepEqual(shiftWindow(window, -1, nowMs), { fromMs: window.fromMs - 6 * 3_600_000, toMs: window.fromMs });
  assert.deepEqual(shiftWindow(window, 1, nowMs), { fromMs: nowMs - 6 * 3_600_000, toMs: nowMs });
  assert.equal(shiftWindow({ fromMs: nowMs - 3_600_000, toMs: nowMs }, 1, nowMs), null);
});
test('buildTrendOverlays projects overlapping alarms and commands, filters unselected devices, and collapses dense rail events', () => {
  const catalog = buildTrendCatalog(centralPlantModel);
  const chillerPower = catalog.points.find((p) => p.sourceKey === 'chiller.power')!;
  const setpointPoint = catalog.points.find((p) => p.sourceKey === 'chiller.chilled_water_temperature_setpoint')!;

  const windowState = resolveTrendWindow({
    window: 'custom',
    from: '2026-10-12T00:00:00.000Z',
    to: '2026-10-12T01:00:00.000Z',
    granularity: 'MINUTE',
    now: new Date('2026-10-12T02:00:00.000Z'),
    timezone: 'Asia/Shanghai',
  });

  const overlays = buildTrendOverlays({
    window: windowState,
    selectedPoints: [chillerPower, setpointPoint],
    catalog,
    showAlarms: true,
    showCommands: true,
    alarms: [
      // Site-wide alarm triggered BEFORE window and still ACTIVE -> clamped [00:00, 01:00]
      {
        alarmId: 'alm-site-active',
        siteId: 'site-1',
        alarmType: 'CHILLED_WATER_RETURN_TOO_COLD',
        title: '冷冻水回水温度过低',
        summary: '回水偏低',
        condition: 'ACTIVE',
        currentSeverity: 'MAJOR',
        peakSeverity: 'MAJOR',
        occurrenceCount: 1,
        firstOccurredAt: '2026-10-11T23:45:00.000Z',
        lastOccurredAt: '2026-10-11T23:45:00.000Z',
        timeline: [],
        version: 1,
      },
      // Selected chiller alarm inside window (00:10:00 -> 00:25:00)
      {
        alarmId: 'alm-chiller-1',
        siteId: 'site-1',
        deviceId: chillerPower.deviceId,
        alarmType: 'HIGH_DISCHARGE_PRESSURE',
        title: '排气压力偏高',
        summary: '排气压力超阈值',
        condition: 'CLEARED',
        currentSeverity: 'WARNING',
        peakSeverity: 'WARNING',
        occurrenceCount: 1,
        firstOccurredAt: '2026-10-12T00:10:00.000Z',
        lastOccurredAt: '2026-10-12T00:10:00.000Z',
        clearedAt: '2026-10-12T00:25:00.000Z',
        timeline: [],
        version: 2,
      },
      // Unselected device alarm -> excluded
      {
        alarmId: 'alm-other-device',
        siteId: 'site-1',
        deviceId: '018f3e00-4000-7000-8000-000000000004',
        alarmType: 'TOWER_VIBRATION',
        title: '冷却塔振动',
        summary: '无关设备',
        condition: 'ACTIVE',
        currentSeverity: 'MINOR',
        peakSeverity: 'MINOR',
        occurrenceCount: 1,
        firstOccurredAt: '2026-10-12T00:15:00.000Z',
        lastOccurredAt: '2026-10-12T00:15:00.000Z',
        timeline: [],
        version: 1,
      },
    ],
    commands: [
      // Dense with alm-chiller-1 at 00:10:30 (within 2.5% of 60m = 90s!) -> should collapse into one cluster!
      {
        commandId: 'cmd-1',
        siteId: 'site-1',
        deviceId: setpointPoint.deviceId,
        pointId: setpointPoint.pointId,
        capability: 'SETPOINT',
        status: 'SUCCEEDED',
        risk: 'LOW',
        approvalPolicy: 'NONE',
        approvalCount: 0,
        requiredApprovalCount: 0,
        parameters: { value: 7.5 },
        transitions: [],
        createdAt: '2026-10-12T00:10:30.000Z',
        updatedAt: '2026-10-12T00:10:35.000Z',
      },
      // Distant command at 00:45:00 -> standalone rail item
      {
        commandId: 'cmd-2',
        siteId: 'site-1',
        deviceId: setpointPoint.deviceId,
        pointId: setpointPoint.pointId,
        capability: 'SETPOINT',
        status: 'AWAITING_APPROVAL',
        risk: 'MEDIUM',
        approvalPolicy: 'SINGLE_APPROVER',
        approvalCount: 0,
        requiredApprovalCount: 1,
        parameters: { value: 8.0 },
        transitions: [],
        createdAt: '2026-10-12T00:45:00.000Z',
        updatedAt: '2026-10-12T00:45:00.000Z',
      },
    ],
  });

  assert.equal(overlays.alarmSpans.length, 2);
  assert.equal(overlays.alarmSpans[0]?.alarm.alarmId, 'alm-site-active');
  assert.equal(overlays.alarmSpans[0]?.clampedStartMs, Date.parse('2026-10-12T00:00:00.000Z'));
  assert.equal(overlays.alarmSpans[0]?.clampedEndMs, Date.parse('2026-10-12T01:00:00.000Z'));
  assert.equal(overlays.commandMarks.length, 2);
  assert.equal(overlays.commandMarks[0]?.atMs, Date.parse('2026-10-12T00:10:30.000Z'));
  assert.match(overlays.commandMarks[0]!.summaryLabel, /7\.5/);

  // 3 rail items: [00:00 site alarm], [00:10 cluster of alm-chiller-1 + cmd-1], [00:45 cmd-2]
  assert.equal(overlays.railItems.length, 3);
  const cluster = overlays.railItems.find((item) => item.events.length > 1);
  assert.ok(cluster, 'expected dense events around 00:10 to collapse into a cluster');
  assert.equal(cluster.events.length, 2);
});

test('buildAlarmTrendSearch and buildFindingTrendSearch construct fault windows and context points', () => {
  const catalog = buildTrendCatalog(centralPlantModel);
  const nowMs = Date.parse('2026-10-12T10:00:00.000Z');

  const alarmSearch = buildAlarmTrendSearch({
    siteId: '018f3e00-1000-7000-8000-000000000001',
    alarm: {
      alarmId: '01a0f6bb-6743-7a45-8552-e42c9b3a647d',
      title: '冷冻水回水温度过低',
      condition: 'CLEARED',
      firstOccurredAt: '2026-10-12T08:10:00.000Z',
      clearedAt: '2026-10-12T08:25:00.000Z',
    },
    catalog,
    nowMs,
  });

  assert.equal(alarmSearch.window, 'custom');
  assert.equal(alarmSearch.from, '2026-10-12T07:40:00.000Z');
  assert.equal(alarmSearch.to, '2026-10-12T08:55:00.000Z');
  assert.equal(alarmSearch.source, 'alarm');
  assert.equal(alarmSearch.sourceId, '01a0f6bb-6743-7a45-8552-e42c9b3a647d');
  assert.equal(alarmSearch.sourceTitle, '冷冻水回水温度过低');
  assert.ok(alarmSearch.points && alarmSearch.points.split(',').length <= MAX_TREND_POINTS);

  const findingSearch = buildFindingTrendSearch({
    siteId: '018f3e00-1000-7000-8000-000000000001',
    finding: {
      id: 'finding-low-dt-1',
      assetId: '01910000-0000-7000-8000-00000000000a',
      findingType: 'CHILLED_WATER_LOW_DELTA_T',
      evaluationFrom: '2026-10-12T09:30:00.000Z',
      evaluationTo: '2026-10-12T09:45:00.000Z',
    },
    title: '冷冻水低温差',
    catalog,
    nowMs,
  });

  assert.equal(findingSearch.window, 'custom');
  assert.equal(findingSearch.from, '2026-10-12T09:00:00.000Z');
  // Clamped to nowMs (10:00) since evaluationTo + 30m would be 10:15 > nowMs!
  assert.equal(findingSearch.to, '2026-10-12T10:00:00.000Z');
  assert.equal(findingSearch.source, 'diagnostic');
  assert.equal(findingSearch.sourceTitle, '冷冻水低温差');
  assert.ok(findingSearch.points?.includes('temperature_difference'));
});

test('zone banquet temperature, cooling tower water 2, and wireless battery/RSSI points project accurately', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const {
    formatTelemetryDisplayValue,
    formatTelemetryUnit,
    telemetryPointDefinition,
  } = await import('../apps/hvac-web/src/domain/centralPlantTelemetry.ts');
  const { buildAssetsRows } = await import('../apps/hvac-web/src/features/assets/model.ts');
  const { buildPlantView, plantReading } = await import('../apps/hvac-web/src/features/operations/realtime/plant-model.ts');

  const zoneTempDef = telemetryPointDefinition('zone.temperature');
  const banquetDef = telemetryPointDefinition('zone.banquet_temperature');
  assert.deepEqual(zoneTempDef, { key: 'zone.temperature', label: '室内温度', defaultUnit: 'Cel', precision: 1 });
  assert.deepEqual(banquetDef, { key: 'zone.banquet_temperature', label: '宴会厅室内温度', defaultUnit: 'Cel', precision: 1 });
  assert.equal(formatTelemetryUnit('mV'), 'mV');
  assert.equal(formatTelemetryUnit('dBm'), 'dBm');
  assert.equal(formatTelemetryUnit('Cel'), '°C');
  assert.equal(formatTelemetryDisplayValue(25.4, banquetDef?.precision), '25.4');
  assert.equal(formatTelemetryDisplayValue(3550, 0), '3550');
  assert.equal(formatTelemetryDisplayValue(-62, 0), '-62');

  const assetModel = JSON.parse(
    readFileSync(resolve(process.cwd(), 'apps/hvac-web/e2e/fixtures/asset-model.json'), 'utf8'),
  ) as import('../apps/hvac-web/src/api/generated/platformGateway.gen.ts').SiteAssetModel;
  const snapshotsPayload = JSON.parse(
    readFileSync(resolve(process.cwd(), 'apps/hvac-web/e2e/fixtures/snapshots.json'), 'utf8'),
  ) as {
    readonly items: {
      readonly deviceId: string;
      readonly status: string;
      readonly snapshot?: import('../apps/hvac-web/src/api/generated/s2Telemetry.gen.ts').DeviceObservationSnapshot;
      readonly problem?: import('../apps/hvac-web/src/api/generated/s2Telemetry.gen.ts').ProblemDetails;
    }[];
  };

  const zoneDeviceId = '018f3e00-4000-7000-8000-000000000008';
  const moduleDeviceId = '018f3e00-4000-7000-8000-000000000020';
  const zoneTemplatePoint = assetModel.telemetryPoints.find((point) => point.reportingDeviceId === zoneDeviceId && point.sourceKey === 'zone.temperature');
  const zoneSnapshotItem = snapshotsPayload.items.find((item) => item.deviceId === zoneDeviceId);
  assert.ok(zoneTemplatePoint);
  assert.ok(zoneSnapshotItem);

  let nextPointSuffix = 101;
  const samplePoint = (pointCode: string, sourceKey: string, displayName: string, unit: string, reportingDeviceId: string) => ({
    ...zoneTemplatePoint,
    id: `01910000-0000-7000-8000-10000000${String(nextPointSuffix++).padStart(4, '0')}`,
    reportingDeviceId,
    pointCode,
    sourceKey,
    displayName,
    unit,
  });

  const nextDevices = [
    ...assetModel.devices,
    {
      ...assetModel.devices.find((device) => device.id === zoneDeviceId)!,
      id: moduleDeviceId,
      code: 'temperature-module',
      displayName: '无线测温集中器 (UID 20)',
      deviceType: 'TEMPERATURE_MODULE',
    },
  ];
  const nextPoints = [
    ...assetModel.telemetryPoints,
    samplePoint('banquet_room_temperature', 'zone.banquet_temperature', '宴会厅室内温度', 'Cel', zoneDeviceId),
    samplePoint('t14', 'acquisition.t14', '冷却水塔水 2（通道 14）', 'Cel', moduleDeviceId),
    samplePoint('t11', 'acquisition.t11', '冷却塔内侧总管（通道 11）', 'Cel', moduleDeviceId),
    samplePoint('t51', 'acquisition.t51', '冷却塔内侧总管（通道 51）', 'Cel', moduleDeviceId),
    samplePoint('t12', 'acquisition.t12', '冷却塔出水（通道 12）', 'Cel', moduleDeviceId),
    samplePoint('t55', 'acquisition.t55', '冷却塔出水（通道 55）', 'Cel', moduleDeviceId),
    samplePoint('v1', 'acquisition.v1', 'A 机组冷冻水出水（通道 1）电池电压', 'mV', moduleDeviceId),
    samplePoint('rssi1', 'acquisition.rssi1', 'A 机组冷冻水出水（通道 1）信号强度', 'dBm', moduleDeviceId),
  ];
  const augmentedModel: typeof assetModel = {
    ...assetModel,
    devices: nextDevices,
    telemetryPoints: nextPoints,
    counts: {
      ...assetModel.counts,
      deviceEndpoints: nextDevices.length,
      points: nextPoints.length,
    },
  };

  const zoneSnapshot = zoneSnapshotItem.snapshot;
  if (!zoneSnapshot) throw new Error('missing zone snapshot fixture');
  const sampleValueTemplate = zoneSnapshot.values[0];
  if (!sampleValueTemplate || sampleValueTemplate.state !== 'PRESENT') {
    throw new Error('expected PRESENT zone temperature sample fixture');
  }
  const makeValue = (key: string, value: number, unit: string) => ({
    ...sampleValueTemplate,
    key,
    state: 'PRESENT' as const,
    value,
    valueType: 'NUMBER' as const,
    unit,
    freshness: 'FRESH' as const,
    quality: 'GOOD' as const,
  });

  const snapshots = new Map<string, import('../apps/hvac-web/src/features/assets/model.ts').AssetsSnapshotResult>();
  for (const item of snapshotsPayload.items) {
    if (item.deviceId === zoneDeviceId && item.snapshot) {
      snapshots.set(item.deviceId, {
        status: 'ok',
        snapshot: {
          ...item.snapshot,
          values: [
            ...item.snapshot.values,
            makeValue('banquet_room_temperature', 25.4, 'Cel'),
          ].sort((left, right) => left.key.localeCompare(right.key)),
        },
      });
    } else if (item.status === 'OK' && item.snapshot) {
      snapshots.set(item.deviceId, { status: 'ok', snapshot: item.snapshot });
    } else if (item.problem) {
      snapshots.set(item.deviceId, { status: 'error', problem: item.problem });
    }
  }
  snapshots.set(moduleDeviceId, {
    status: 'ok',
    snapshot: {
      ...zoneSnapshot,
      deviceId: moduleDeviceId,
      values: [
        makeValue('t14', 33.8, 'Cel'),
        makeValue('t11', 31.2, 'Cel'),
        makeValue('t51', 31.2, 'Cel'),
        makeValue('t12', 30.7, 'Cel'),
        makeValue('t55', 30.7, 'Cel'),
        makeValue('v1', 3550, 'mV'),
        makeValue('rssi1', -62, 'dBm'),
      ].sort((left, right) => left.key.localeCompare(right.key)),
    },
  });

  const rows = buildAssetsRows({
    assetModel: augmentedModel,
    snapshots,
    now: new Date('2026-10-01T15:30:00.000Z'),
  });
  const plant = buildPlantView(rows);

  assert.equal(plantReading(plant, 'zone.temperature')?.display, '24.1');
  assert.equal(plantReading(plant, 'zone.temperature')?.unit, '°C');
  assert.equal(plantReading(plant, 'zone.banquet_temperature')?.display, '25.4');
  assert.equal(plantReading(plant, 'zone.banquet_temperature')?.unit, '°C');

  const concentrator = plant.devices.find((device) => device.deviceId === moduleDeviceId);
  assert.ok(concentrator);
  assert.equal(concentrator.category, 'ACQUISITION');
  assert.equal(concentrator.reading('acquisition.t14')?.display, '33.8');
  assert.equal(concentrator.reading('acquisition.t11')?.display, '31.2');
  assert.equal(concentrator.reading('acquisition.t51')?.display, '31.2');
  assert.equal(concentrator.reading('acquisition.t12')?.display, '30.7');
  assert.equal(concentrator.reading('acquisition.t55')?.display, '30.7');
  assert.equal(concentrator.reading('acquisition.v1')?.display, '3550');
  assert.equal(concentrator.reading('acquisition.v1')?.unit, 'mV');
  assert.equal(concentrator.reading('acquisition.rssi1')?.display, '-62');
  assert.equal(concentrator.reading('acquisition.rssi1')?.unit, 'dBm');
});

test('resolveTelemetryPointLabel prefers Chinese labels and maps known English telemetry keys', () => {
  assert.equal(
    resolveTelemetryPointLabel({
      sourceKey: 'chiller.run_state',
      pointCode: 'run_state',
      displayName: 'chiller run state',
    }),
    '运行状态',
  );
  assert.equal(
    resolveTelemetryPointLabel({
      sourceKey: 'btu_meter.return_water_temperature',
      pointCode: 'return_water_temperature',
      displayName: 'btu meter return water temperature',
    }),
    '回水温度',
  );
  assert.equal(
    resolveTelemetryPointLabel({
      sourceKey: 'hvac_meter.energy',
      pointCode: 'energy',
      displayName: '冷站主表有功电量',
    }),
    '冷站主表有功电量',
  );
  assert.equal(
    resolveTelemetryPointLabel({
      sourceKey: null,
      pointCode: 'temperature',
      displayName: '',
    }),
    '温度',
  );
  assert.equal(
    resolveTelemetryPointLabel({
      sourceKey: 'custom.metric',
      pointCode: 'custom_metric',
      displayName: '',
    }),
    'custom_metric',
  );
});

test('combineTrendsStatus prioritizes active and overlapping alarms over calm reading verdicts', () => {
  const calm = { tone: 'normal' as const, text: '设置了正常范围的 3 个读数都在范围内' };
  assert.deepEqual(combineTrendsStatus(calm, []), calm);

  const withActive = combineTrendsStatus(calm, [
    {
      alarmId: 'alarm-cleared',
      title: '冷冻水回水温度过低',
      condition: 'CLEARED',
      currentSeverity: 'MAJOR',
      lastOccurredAt: '2026-10-12T08:00:00Z',
    },
    {
      alarmId: 'alarm-active',
      title: '1# 冷机出水温度过高',
      condition: 'ACTIVE',
      currentSeverity: 'CRITICAL',
      lastOccurredAt: '2026-10-12T09:00:00Z',
    },
  ]);
  assert.equal(withActive?.tone, 'critical');
  assert.equal(withActive?.topAlarmId, 'alarm-active');
  assert.match(withActive?.text ?? '', /活动告警：1# 冷机出水温度过高/);
  assert.match(withActive?.text ?? '', /都在范围内/);

  const majorReadingWithInfoAlarm = combineTrendsStatus(
    { tone: 'major', text: '1 个读数超出正常范围' },
    [
      {
        alarmId: 'alarm-info',
        title: '冷站开机提醒',
        condition: 'CLEARED',
        currentSeverity: 'INFO',
        lastOccurredAt: '2026-10-12T07:00:00Z',
      },
    ],
  );
  assert.equal(majorReadingWithInfoAlarm?.tone, 'major');
});
