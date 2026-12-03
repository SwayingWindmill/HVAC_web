import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  OperatingException,
  OperatingSchedule,
  SiteAssetModel,
} from '../apps/hvac-web/src/api/generated/platformGateway.gen.ts';
import type { DeviceHistoryAggregateBucket } from '../apps/hvac-web/src/api/generated/s2Telemetry.gen.ts';
import {
  buildDeviationTrendsSearch,
  buildDeviationWorkOrderDraft,
  detectUnscheduledRunningDeviations,
  extractSchedulePlantMonitorTargets,
  findActiveDeviationWorkOrder,
  findOverlappingMinuteSlot,
  mergeWeeklyScheduleSpans,
  buildActualRunSegments,
  classifyRunningBuckets,
  estimateDeviationEnergyKwh,
  pendingChangesByDate,
  resolveEffectiveRange,
  resolvePlanState,
  summarizeDeviations,
  summarizeWeeklyRule,
  splitScheduleSlotDraft,
  validateCoolingSlotRowInput,
} from '../apps/hvac-web/src/features/schedules/schedule-model.ts';

const SITE_ID = '018f3e00-1000-7000-8000-000000000001';
const TENANT_ID = '018f3d00-0000-7000-8000-000000000001';
const TIMEZONE = 'Asia/Shanghai';
const CHILLER_DEVICE_ID = '018f3e00-4000-7000-8000-000000000001';
const PUMP_DEVICE_ID = '018f3e00-4000-7000-8000-000000000002';

function buildMinimalAssetModel(ratedPowerKw?: number): SiteAssetModel {
  return {
    schemaVersion: 2,
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    spaces: [],
    assets: [
      {
        id: '01910000-0000-7000-8000-000000000005',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        code: 'chiller-01',
        displayName: '1 号离心冷水机',
        assetType: 'CHILLER',
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: '01910000-0000-7000-8000-000000000006',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        code: 'chwp-01',
        displayName: '1 号冷冻水泵',
        assetType: 'CHILLED_WATER_PUMP',
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    devices: [
      {
        id: CHILLER_DEVICE_ID,
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        code: 'chiller-01',
        displayName: '1 号离心冷水机通信端点',
        deviceType: 'CHILLER_CONTROLLER',
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: PUMP_DEVICE_ID,
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        code: 'chwp-01',
        displayName: '1 号冷冻水泵通信端点',
        deviceType: 'PUMP_CONTROLLER',
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    sensors: [],
    telemetryPoints: [
      {
        id: '01910000-0000-7000-8000-00000000001c',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        reportingDeviceId: CHILLER_DEVICE_ID,
        sensorId: null,
        pointCode: 'power',
        sourceKey: 'chiller.power',
        displayName: '冷水机有功功率',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        unit: 'kW',
        writable: false,
        sampleIntervalMs: 30000,
        publishIntervalMs: 30000,
        staleAfterMs: 60000,
        counterDecreaseMode: null,
        counterRolloverModulus: null,
        sourceMetadata: ratedPowerKw ? { ratedPowerKw } : {},
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: '01910000-0000-7000-8000-000000000014',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        reportingDeviceId: CHILLER_DEVICE_ID,
        sensorId: null,
        pointCode: 'run_state',
        sourceKey: 'chiller.run_state',
        displayName: '冷水机运行状态',
        pointType: 'STATE',
        valueType: 'STRING',
        unit: null,
        writable: false,
        sampleIntervalMs: 30000,
        publishIntervalMs: 30000,
        staleAfterMs: 60000,
        counterDecreaseMode: null,
        counterRolloverModulus: null,
        sourceMetadata: {},
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: '01910000-0000-7000-8000-000000000024',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        reportingDeviceId: PUMP_DEVICE_ID,
        sensorId: null,
        pointCode: 'run_state',
        sourceKey: 'chwp.run_state',
        displayName: '冷冻水泵运行状态',
        pointType: 'STATE',
        valueType: 'STRING',
        unit: null,
        writable: false,
        sampleIntervalMs: 30000,
        publishIntervalMs: 30000,
        staleAfterMs: 60000,
        counterDecreaseMode: null,
        counterRolloverModulus: null,
        sourceMetadata: {},
        status: 'ACTIVE',
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    relationships: [
      {
        id: '01910000-0000-7000-8000-000000000091',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        fromType: 'DEVICE',
        fromId: CHILLER_DEVICE_ID,
        toType: 'ASSET',
        toId: '01910000-0000-7000-8000-000000000005',
        role: 'MONITORS',
        status: 'ACTIVE',
        validFrom: '2026-10-01T00:00:00.000Z',
        validTo: null,
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: '01910000-0000-7000-8000-000000000092',
        tenantId: TENANT_ID,
        siteId: SITE_ID,
        fromType: 'DEVICE',
        fromId: PUMP_DEVICE_ID,
        toType: 'ASSET',
        toId: '01910000-0000-7000-8000-000000000006',
        role: 'MONITORS',
        status: 'ACTIVE',
        validFrom: '2026-10-01T00:00:00.000Z',
        validTo: null,
        revision: 1,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    counts: { spaces: 0, assets: 2, deviceEndpoints: 2, physicalSensors: 0, points: 3 },
  };
}

test('splitScheduleSlotDraft splits cross-midnight slot across Sunday->Monday with shared UUIDv7 spanGroupId and mergeWeeklyScheduleSpans restores it', () => {
  const split = splitScheduleSlotDraft({
    dayOfWeek: 7,
    startMinute: 22 * 60,
    endMinute: 6 * 60,
    crossesMidnight: true,
    targetSupplyTempC: 7.5,
  });

  assert.equal(split.length, 2);
  assert.ok(split[0].spanGroupId);
  assert.match(
    split[0].spanGroupId!,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.equal(split[0].spanGroupId, split[1].spanGroupId);
  assert.deepEqual(
    split.map((s) => ({
      dayOfWeek: s.dayOfWeek,
      startMinute: s.startMinute,
      endMinute: s.endMinute,
      targetSupplyTempC: s.targetSupplyTempC,
    })),
    [
      { dayOfWeek: 7, startMinute: 1320, endMinute: 1440, targetSupplyTempC: 7.5 },
      { dayOfWeek: 1, startMinute: 0, endMinute: 360, targetSupplyTempC: 7.5 },
    ],
  );

  const normal = splitScheduleSlotDraft({
    dayOfWeek: 1,
    startMinute: 8 * 60,
    endMinute: 21 * 60,
    crossesMidnight: false,
    targetSupplyTempC: 7.0,
  });
  assert.equal(normal.length, 1);
  assert.equal(normal[0].spanGroupId, undefined);

  const merged = mergeWeeklyScheduleSpans([...normal, ...split]);
  assert.equal(merged.length, 2);
  const crossSpan = merged.find((item) => item.crossesMidnight);
  assert.ok(crossSpan);
  assert.equal(crossSpan.dayOfWeek, 7);
  assert.equal(crossSpan.startMinute, 1320);
  assert.equal(crossSpan.endMinute, 360);
  assert.equal(crossSpan.targetSupplyTempC, 7.5);
});

test('resolveEffectiveRange applies APPROVED exceptions as full-day 00:00-24:00 overrides without leaving truncated weekly remnants', () => {
  const crossMidnightFriday = splitScheduleSlotDraft({
    dayOfWeek: 5,
    startMinute: 22 * 60,
    endMinute: 6 * 60,
    crossesMidnight: true,
    targetSupplyTempC: 7.5,
  });

  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000001',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '办公楼工作日计划',
    preCoolLeadMinutes: 45,
    coastDownLagMinutes: 30,
    revision: 2,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-10-12T01:00:00.000Z',
    slots: [
      { dayOfWeek: 1, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7.0 },
      { dayOfWeek: 2, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7.0 },
      { dayOfWeek: 3, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7.0 },
      { dayOfWeek: 4, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7.0 },
      { dayOfWeek: 5, startMinute: 480, endMinute: 1200, targetSupplyTempC: 7.0 },
      ...crossMidnightFriday, // Spills 00:00-06:00 into Saturday (dayOfWeek=6)!
    ],
  };

  // Week of Monday 2026-10-12 .. Sunday 2026-10-18 (Asia/Shanghai)
  const exceptions: OperatingException[] = [
    {
      id: '01990000-7000-7000-8000-000000000001',
      tenantId: TENANT_ID,
      siteId: SITE_ID,
      title: '周三冷机保养全天停机',
      kind: 'MAINTENANCE_WINDOW',
      startDate: '2026-10-14',
      endDate: '2026-10-14',
      replacementSlots: [],
      reason: '蒸发器清洗',
      status: 'APPROVED',
      requestedBy: '018f3e00-2000-7000-8000-000000000002',
      requestedByDisplay: '周敏',
      decidedBy: '018f3e00-2000-7000-8000-000000000001',
      decidedByDisplay: '李工',
      decidedAt: '2026-10-12T02:00:00.000Z',
      decisionNote: '同意',
      revision: 2,
      createdAt: '2026-10-12T01:30:00.000Z',
      updatedAt: '2026-10-12T02:00:00.000Z',
    },
    {
      id: '01990000-7000-7000-8000-000000000002',
      tenantId: TENANT_ID,
      siteId: SITE_ID,
      title: '周六展厅加班供冷',
      kind: 'OVERTIME_COOLING',
      startDate: '2026-10-17',
      endDate: '2026-10-17',
      replacementSlots: [{ startMinute: 600, endMinute: 1080, targetSupplyTempC: 7.5 }],
      reason: '周末客户接待',
      status: 'APPROVED',
      requestedBy: '018f3e00-2000-7000-8000-000000000002',
      requestedByDisplay: '周敏',
      decidedBy: '018f3e00-2000-7000-8000-000000000001',
      decidedByDisplay: '李工',
      decidedAt: '2026-10-12T03:00:00.000Z',
      decisionNote: '同意',
      revision: 2,
      createdAt: '2026-10-12T02:30:00.000Z',
      updatedAt: '2026-10-12T03:00:00.000Z',
    },
    {
      // Pending approval must NOT override Thursday!
      id: '01990000-7000-7000-8000-000000000003',
      tenantId: TENANT_ID,
      siteId: SITE_ID,
      title: '周四临时停机待批',
      kind: 'HOLIDAY_SHUTDOWN',
      startDate: '2026-10-15',
      endDate: '2026-10-15',
      replacementSlots: [],
      reason: '待确认',
      status: 'PENDING_APPROVAL',
      requestedBy: '018f3e00-2000-7000-8000-000000000002',
      requestedByDisplay: '周敏',
      decidedBy: null,
      decidedByDisplay: null,
      decidedAt: null,
      decisionNote: '',
      revision: 1,
      createdAt: '2026-10-12T04:00:00.000Z',
      updatedAt: '2026-10-12T04:00:00.000Z',
    },
  ];

  const week = resolveEffectiveRange({
    schedule,
    exceptions,
    startDate: '2026-10-12',
    dayCount: 7,
    timezone: TIMEZONE,
  });

  assert.equal(week.days.length, 7);
  assert.equal(week.startDate, '2026-10-12');
  assert.equal(week.endDate, '2026-10-18');

  // Wednesday (index 2): MAINTENANCE_WINDOW -> 0 effective slots!
  const wednesday = week.days[2];
  assert.equal(wednesday.date, '2026-10-14');
  assert.equal(wednesday.approvedException?.id, '01990000-7000-7000-8000-000000000001');
  assert.equal(wednesday.effectiveSlots.length, 0);

  // Thursday (index 3): PENDING_APPROVAL does not override weekly 08:00-21:00!
  const thursday = week.days[3];
  assert.equal(thursday.approvedException, null);
  assert.equal(thursday.effectiveSlots.length, 1);
  assert.equal(thursday.effectiveSlots[0].startMinute, 480);

  // Saturday (index 5): OVERTIME_COOLING replaces entire 00:00-24:00, eliminating Friday's 00:00-06:00 spillover!
  const saturday = week.days[5];
  assert.equal(saturday.date, '2026-10-17');
  assert.equal(saturday.approvedException?.kind, 'OVERTIME_COOLING');
  assert.deepEqual(
    saturday.effectiveSlots.map((slot) => [slot.startMinute, slot.endMinute]),
    [[600, 1080]],
  );
});

test('detectUnscheduledRunningDeviations respects pre-cool/coast-down grace windows, detects OFF-window plant operation, clears after OVERTIME_COOLING approval, and builds Trends + EXTERNAL WorkOrder links', () => {
  const assetModel = buildMinimalAssetModel(400); // 10% ratedPower = 40 kW
  const targets = extractSchedulePlantMonitorTargets(assetModel);
  assert.equal(targets.length, 2);

  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000001',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '办公楼工作日计划',
    preCoolLeadMinutes: 45, // 07:15-08:00 is grace window
    coastDownLagMinutes: 30, // 21:00-21:30 is grace window
    revision: 1,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-10-12T00:00:00.000Z',
    slots: [{ dayOfWeek: 1, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7.0 }],
  };

  // Monday 2026-10-12 in Asia/Shanghai (UTC+8):
  // 00:00 CST = 2026-10-11T16:00:00.000Z
  const mondayMidnightUtc = Date.parse('2026-10-11T16:00:00.000Z');
  const quarterHour = (localMinuteStart: number, powerKw: number): DeviceHistoryAggregateBucket => {
    const startMs = mondayMidnightUtc + localMinuteStart * 60_000;
    return {
      telemetryKey: 'power',
      pointId: '01910000-0000-7000-8000-00000000001c',
      pointRevision: 1,
      pointType: 'TELEMETRY',
      unit: 'kW',
      periodStart: new Date(startMs).toISOString(),
      periodEnd: new Date(startMs + 15 * 60_000).toISOString(),
      quality: { good: 30, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
      completeness: 1,
      gauge: {
        average: powerKw,
        minimum: powerKw,
        maximum: powerKw,
        first: powerKw,
        last: powerKw,
        sampleCount: 30,
      },
    };
  };

  const bucketsByDevice = new Map<string, readonly DeviceHistoryAggregateBucket[]>([
    [
      CHILLER_DEVICE_ID,
      [
        quarterHour(7 * 60 + 15, 180), // 07:15-07:30 inside 45m pre-cool grace -> NO deviation!
        quarterHour(7 * 60 + 30, 210), // 07:30-07:45 inside 45m pre-cool grace -> NO deviation!
        quarterHour(21 * 60 + 15, 120), // 21:15-21:30 inside 30m coast-down grace -> NO deviation!
        quarterHour(22 * 60 + 0, 18), // 22:00-22:15 < 40 kW (10% of 400 kW) -> standby, NO deviation!
        quarterHour(22 * 60 + 30, 165), // 22:30-22:45 >= 40 kW in OFF window -> DEVIATION!
        quarterHour(22 * 60 + 45, 175), // 22:45-23:00 >= 40 kW in OFF window -> merged into 30m DEVIATION!
      ],
    ],
  ]);

  const nowMs = mondayMidnightUtc + 23 * 60 * 60_000 + 30 * 60_000; // Monday 23:30 CST
  const weekWithoutException = resolveEffectiveRange({
    schedule,
    exceptions: [],
    startDate: '2026-10-12',
    dayCount: 7,
    timezone: TIMEZONE,
  });

  const deviations = detectUnscheduledRunningDeviations({
    siteId: SITE_ID,
    range: weekWithoutException,
    targets,
    bucketsByDevice,
    nowMs,
  });

  assert.equal(deviations.length, 1);
  const [dev] = deviations;
  assert.equal(dev.date, '2026-10-12');
  assert.equal(dev.dayOfWeek, 1);
  assert.equal(dev.startMinute, 22 * 60 + 30);
  assert.equal(dev.endMinute, 23 * 60);
  assert.equal(dev.durationMinutes, 30);
  assert.equal(dev.averagePowerKw, 170);
  assert.deepEqual(dev.runningDeviceNames, ['1 号离心冷水机']);

  // The actual-running line covers every running bucket, grace windows included; standby (18 kW) is not running.
  const runningBuckets = classifyRunningBuckets({ range: weekWithoutException, targets, bucketsByDevice, nowMs });
  assert.deepEqual(
    buildActualRunSegments(runningBuckets).map((segment) => [segment.date, segment.startMinute, segment.endMinute]),
    [
      ['2026-10-12', 7 * 60 + 15, 7 * 60 + 45],
      ['2026-10-12', 21 * 60 + 15, 21 * 60 + 30],
      ['2026-10-12', 22 * 60 + 30, 23 * 60],
    ],
  );
  // Extra energy is average chiller power × duration: 170 kW × 0.5 h.
  assert.equal(estimateDeviationEnergyKwh(dev), 85);
  assert.deepEqual(summarizeDeviations([dev]), { count: 1, minutes: 30, energyKwh: 85, energyPartial: false });
  assert.deepEqual(
    summarizeDeviations([dev, { ...dev, id: 'deviation:state-only', averagePowerKw: null, maxPowerKw: null }]),
    { count: 2, minutes: 60, energyKwh: 85, energyPartial: true },
  );

  // Trends deep-link jumps directly to the deviation window with QUARTER_HOUR granularity and monitored points.
  const trendsSearch = buildDeviationTrendsSearch(dev, targets);
  assert.equal(trendsSearch.window, 'custom');
  assert.equal(trendsSearch.granularity, 'QUARTER_HOUR');
  assert.ok(trendsSearch.points?.includes(`${CHILLER_DEVICE_ID}:power`));

  // Work-order draft uses EXTERNAL origin and deduplicates unclosed work orders.
  const draft = buildDeviationWorkOrderDraft(SITE_ID, dev);
  assert.deepEqual(draft.sourceReferences, [
    {
      domain: 'EXTERNAL',
      resourceId: `operating-schedule-deviation:${SITE_ID}:${new Date(dev.startMs).toISOString()}`,
      relationship: 'ORIGIN',
    },
  ]);
  assert.match(draft.initial.title, /计划外开机核查/);
  assert.equal(
    findActiveDeviationWorkOrder(
      [
        { workOrderId: 'wo-closed', status: 'COMPLETED', createdAt: '2026-10-12T15:05:00Z', sourceReferences: draft.sourceReferences },
        { workOrderId: 'wo-active', status: 'IN_PROGRESS', createdAt: '2026-10-12T15:10:00Z', sourceReferences: draft.sourceReferences },
      ],
      SITE_ID,
      dev,
    )?.workOrderId,
    'wo-active',
  );

  // Once an OVERTIME_COOLING exception covering Monday 2026-10-12 08:00-23:00 is APPROVED, the deviation clears!
  const approvedOvertime: OperatingException = {
    id: '01990000-7000-7000-8000-000000000099',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    title: '周一晚间加班供冷补登',
    kind: 'OVERTIME_COOLING',
    startDate: '2026-10-12',
    endDate: '2026-10-12',
    replacementSlots: [{ startMinute: 480, endMinute: 23 * 60, targetSupplyTempC: 7.0 }],
    reason: '租户晚间活动延时供冷',
    status: 'APPROVED',
    requestedBy: '018f3e00-2000-7000-8000-000000000002',
    requestedByDisplay: '周敏',
    decidedBy: '018f3e00-2000-7000-8000-000000000001',
    decidedByDisplay: '李工',
    decidedAt: '2026-10-12T15:20:00.000Z',
    decisionNote: '补批通过',
    revision: 2,
    createdAt: '2026-10-12T15:15:00.000Z',
    updatedAt: '2026-10-12T15:20:00.000Z',
  };

  const weekWithApprovedOvertime = resolveEffectiveRange({
    schedule,
    exceptions: [approvedOvertime],
    startDate: '2026-10-12',
    dayCount: 7,
    timezone: TIMEZONE,
  });
  const clearedDeviations = detectUnscheduledRunningDeviations({
    siteId: SITE_ID,
    range: weekWithApprovedOvertime,
    targets,
    bucketsByDevice,
    nowMs,
  });
  assert.equal(clearedDeviations.length, 0);
});

test('extractSchedulePlantMonitorTargets reads Asset.ratedPower, matches Songyaxuan power_total + PROVISIONAL_READINGS chwp-main, and validates slot rows', () => {
  const baseModel = buildMinimalAssetModel();
  const songyaxuanStyleModel: SiteAssetModel = {
    ...baseModel,
    assets: [
      {
        ...baseModel.assets[0],
        code: 'chiller-a',
        displayName: 'A 机组',
        ratedPower: 300, // 10% threshold = 30 kW on Asset directly!
      },
    ],
    devices: [
      {
        ...baseModel.devices[0],
        code: 'meter-uid1',
        displayName: 'A 机组电表（1 号，UID 1）',
        deviceType: 'HVAC_POWER_METER',
      },
      {
        ...baseModel.devices[1],
        code: 'chwp-main',
        displayName: '冷冻水泵（总管）',
        deviceType: 'PROVISIONAL_READINGS',
      },
    ],
    telemetryPoints: [
      {
        ...baseModel.telemetryPoints[0],
        pointCode: 'power_total',
        sourceKey: 'chiller.power',
        sourceMetadata: {}, // Empty metadata: must pick up Asset.ratedPower = 300
      },
      baseModel.telemetryPoints[1],
      baseModel.telemetryPoints[2],
    ],
    relationships: [baseModel.relationships[0]], // Chiller meter has MONITORS -> CHILLER; chwp-main has no Asset relationship!
  };

  const targets = extractSchedulePlantMonitorTargets(songyaxuanStyleModel);
  assert.equal(targets.length, 2);
  const chillerTarget = targets.find((item) => item.role === 'CHILLER');
  const pumpTarget = targets.find((item) => item.role === 'CHILLED_WATER_PUMP');
  assert.ok(chillerTarget);
  assert.ok(pumpTarget);
  assert.equal(chillerTarget.powerKey, 'power_total');
  assert.equal(chillerTarget.ratedPowerKw, 300);

  const mondayMidnightUtc = Date.parse('2026-10-11T16:00:00.000Z');
  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000002',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '松雅轩运行计划',
    preCoolLeadMinutes: 0,
    coastDownLagMinutes: 0,
    revision: 1,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-10-12T00:00:00.000Z',
    slots: [{ dayOfWeek: 1, startMinute: 480, endMinute: 1080 }],
  };
  const week = resolveEffectiveRange({
    schedule,
    exceptions: [],
    startDate: '2026-10-12',
    dayCount: 7,
    timezone: TIMEZONE,
  });

  const makeBucket = (minuteStart: number, kw: number): DeviceHistoryAggregateBucket => ({
    telemetryKey: 'power_total',
    pointId: '01910000-0000-7000-8000-00000000001c',
    pointRevision: 1,
    pointType: 'TELEMETRY',
    unit: 'kW',
    periodStart: new Date(mondayMidnightUtc + minuteStart * 60_000).toISOString(),
    periodEnd: new Date(mondayMidnightUtc + (minuteStart + 15) * 60_000).toISOString(),
    quality: { good: 30, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
    completeness: 1,
    gauge: { average: kw, minimum: kw, maximum: kw, first: kw, last: kw, sampleCount: 30 },
  });

  const deviations = detectUnscheduledRunningDeviations({
    siteId: SITE_ID,
    range: week,
    targets,
    bucketsByDevice: new Map([
      [
        CHILLER_DEVICE_ID,
        [
          makeBucket(2 * 60, 25), // 25 kW < 30 kW (10% of 300 kW) -> ignored standby
          makeBucket(3 * 60, 35), // 35 kW >= 30 kW -> flagged!
        ],
      ],
    ]),
    nowMs: mondayMidnightUtc + 6 * 60 * 60_000,
  });
  assert.equal(deviations.length, 1);
  assert.equal(deviations[0].startMinute, 180);
  assert.equal(deviations[0].averagePowerKw, 35);

  const invalidCross = validateCoolingSlotRowInput({
    rowLabel: '第 1 行',
    startTime: '22:00',
    endTime: '02:00',
    crossesMidnight: false,
    allowCrossMidnight: true,
    targetSupplyTempInput: '7',
  });
  assert.equal(invalidCross.ok, false);

  const validCross = validateCoolingSlotRowInput({
    rowLabel: '第 1 行',
    startTime: '22:00',
    endTime: '02:00',
    crossesMidnight: true,
    allowCrossMidnight: true,
    targetSupplyTempInput: '7.5',
  });
  assert.equal(validCross.ok, true);

  assert.ok(
    findOverlappingMinuteSlot([
      { startMinute: 480, endMinute: 720 },
      { startMinute: 700, endMinute: 900 },
    ]),
  );
});

test('detectUnscheduledRunningDeviations prefers run_state over power for combined-feeder C/D chillers and adds feederAuxiliaryPowerKw fallback', () => {
  const baseModel = buildMinimalAssetModel(127.5);
  const cdModel: SiteAssetModel = {
    ...baseModel,
    assets: [
      {
        ...baseModel.assets[0],
        code: 'chiller-c',
        displayName: 'C 机组',
        ratedPower: 127.5,
      },
    ],
    devices: [
      {
        ...baseModel.devices[0],
        code: 'meter-uid5',
        displayName: 'C 机组电表',
        deviceType: 'HVAC_POWER_METER',
      },
    ],
    telemetryPoints: [
      {
        ...baseModel.telemetryPoints[0],
        pointCode: 'power_total',
        sourceKey: 'chiller.power',
        sourceMetadata: { ratedPowerKw: 127.5, feederAuxiliaryPowerKw: 30 },
      },
      baseModel.telemetryPoints[1],
    ],
    relationships: [baseModel.relationships[0]],
  };

  const targets = extractSchedulePlantMonitorTargets(cdModel);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].feederAuxiliaryPowerKw, 30);

  const mondayMidnightUtc = Date.parse('2026-10-11T16:00:00.000Z');
  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000003',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '松雅轩运行计划',
    preCoolLeadMinutes: 0,
    coastDownLagMinutes: 0,
    revision: 1,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-10-12T00:00:00.000Z',
    slots: [{ dayOfWeek: 1, startMinute: 480, endMinute: 1080 }],
  };
  const week = resolveEffectiveRange({
    schedule,
    exceptions: [],
    startDate: '2026-10-12',
    dayCount: 7,
    timezone: TIMEZONE,
  });

  const makePowerBucket = (minuteStart: number, kw: number): DeviceHistoryAggregateBucket => ({
    telemetryKey: 'power_total',
    pointId: '01910000-0000-7000-8000-00000000001c',
    pointRevision: 1,
    pointType: 'TELEMETRY',
    unit: 'kW',
    periodStart: new Date(mondayMidnightUtc + minuteStart * 60_000).toISOString(),
    periodEnd: new Date(mondayMidnightUtc + (minuteStart + 15) * 60_000).toISOString(),
    quality: { good: 3, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
    completeness: 1,
    gauge: { average: kw, minimum: kw, maximum: kw, first: kw, last: kw, sampleCount: 3 },
  });
  const makeStateBucket = (minuteStart: number, stateValue: string): DeviceHistoryAggregateBucket => ({
    telemetryKey: 'run_state',
    pointId: '01910000-0000-7000-8000-000000000014',
    pointRevision: 1,
    pointType: 'STATE',
    unit: null,
    periodStart: new Date(mondayMidnightUtc + minuteStart * 60_000).toISOString(),
    periodEnd: new Date(mondayMidnightUtc + (minuteStart + 15) * 60_000).toISOString(),
    quality: { good: 3, partial: 0, estimated: 0, manual: 0, stale: 0, invalid: 0 },
    completeness: 1,
    state: {
      valueType: 'STRING',
      lastValue: stateValue,
      sampleCount: 3,
      changeCount: 0,
      stateCounts: [{ value: stateValue, count: 3 }],
    },
  });

  const deviations = detectUnscheduledRunningDeviations({
    siteId: SITE_ID,
    range: week,
    targets,
    bucketsByDevice: new Map([
      [
        CHILLER_DEVICE_ID,
        [
          // 38 kW standby (aux pumps only) with run_state 'standby': must NOT flag!
          makePowerBucket(60, 38),
          makeStateBucket(60, 'standby'),
          // 70 kW with run_state 'RUNNING': MUST flag!
          makePowerBucket(120, 70),
          makeStateBucket(120, 'RUNNING'),
          // Power-only fallback (no run_state bucket): 38 kW < 42.75 kW (30 + 12.75) -> NOT flagged!
          makePowerBucket(180, 38),
          // Power-only fallback (no run_state bucket): 58 kW >= 42.75 kW -> MUST flag!
          makePowerBucket(240, 58),
        ],
      ],
    ]),
    nowMs: mondayMidnightUtc + 6 * 60 * 60_000,
  });

  assert.equal(deviations.length, 2);
  assert.equal(deviations[0].startMinute, 120);
  assert.equal(deviations[0].averagePowerKw, 70);
  assert.equal(deviations[1].startMinute, 240);
  assert.equal(deviations[1].averagePowerKw, 58);
});

test('two-week range around today: dates cross a month, weekly rule reads as words, pending requests preview per date, and now resolves to cooling or the next start', () => {
  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000002',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '商场周计划',
    preCoolLeadMinutes: 30,
    coastDownLagMinutes: 30,
    revision: 3,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-11-01T00:00:00.000Z',
    slots: [
      ...[1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startMinute: 480, endMinute: 1260, targetSupplyTempC: 7 })),
      { dayOfWeek: 6, startMinute: 540, endMinute: 1080 },
    ],
  };
  const pendingOvertime: OperatingException = {
    id: '01990000-7000-7000-8000-0000000000a1',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    title: '周六加班供冷',
    kind: 'OVERTIME_COOLING',
    startDate: '2026-12-05',
    endDate: '2026-12-05',
    replacementSlots: [{ startMinute: 540, endMinute: 1320 }],
    reason: '商场周年庆闭店延后',
    status: 'PENDING_APPROVAL',
    requestedBy: '018f3e00-2000-7000-8000-000000000002',
    requestedByDisplay: '王磊',
    decidedBy: null,
    decidedByDisplay: null,
    decidedAt: null,
    decisionNote: '',
    revision: 1,
    createdAt: '2026-12-01T02:12:00.000Z',
    updatedAt: '2026-12-01T02:12:00.000Z',
  };
  const pendingMaintenance: OperatingException = {
    ...pendingOvertime,
    id: '01990000-7000-7000-8000-0000000000a2',
    title: '冷机年度检修',
    kind: 'MAINTENANCE_WINDOW',
    startDate: '2026-12-05',
    endDate: '2026-12-08',
    replacementSlots: [],
    createdAt: '2026-12-02T01:40:00.000Z',
  };

  const range = resolveEffectiveRange({
    schedule,
    exceptions: [pendingOvertime, pendingMaintenance],
    startDate: '2026-11-26',
    dayCount: 14,
    timezone: TIMEZONE,
  });
  assert.equal(range.days.length, 14);
  assert.equal(range.endDate, '2026-12-09');
  assert.deepEqual(
    range.days.slice(4, 7).map((day) => [day.date, day.label]),
    [['2026-11-30', '周一'], ['2026-12-01', '周二'], ['2026-12-02', '周三']],
  );
  // Pending requests never change the effective plan.
  assert.equal(range.days.find((day) => day.date === '2026-12-05')?.effectiveSlots.length, 1);

  assert.deepEqual(summarizeWeeklyRule(schedule.slots), [
    { days: '周一至周五', ranges: ['08:00–21:00'], bars: [{ startMinute: 480, endMinute: 1260 }] },
    { days: '周六', ranges: ['09:00–18:00'], bars: [{ startMinute: 540, endMinute: 1080 }] },
    { days: '周日', ranges: [], bars: [] },
  ]);

  const changes = pendingChangesByDate(range, [pendingMaintenance, pendingOvertime]);
  // The earliest submitted request leads on a shared date; the other is counted.
  assert.equal(changes.get('2026-12-05')?.exception.id, pendingOvertime.id);
  assert.deepEqual(changes.get('2026-12-05')?.proposedSlots, [{ startMinute: 540, endMinute: 1320 }]);
  assert.equal(changes.get('2026-12-05')?.otherPendingCount, 1);
  assert.deepEqual(changes.get('2026-12-08')?.proposedSlots, []);
  assert.equal(changes.has('2026-12-04'), false);

  // Wednesday 2026-12-02 15:20 CST is inside the 08:00–21:00 slot; 22:00 is off with Thursday 08:00 next.
  const cooling = resolvePlanState(range, Date.parse('2026-12-02T07:20:00.000Z'));
  assert.equal(cooling.kind, 'COOLING');
  assert.equal(cooling.kind === 'COOLING' ? new Date(cooling.stopMs).toISOString() : null, '2026-12-02T13:00:00.000Z');
  const off = resolvePlanState(range, Date.parse('2026-12-02T14:00:00.000Z'));
  assert.equal(off.kind === 'OFF' ? off.nextStart?.date : null, '2026-12-03');
});

test('page summary: status line and numbers come from the range on screen, and a failed history read shows "—" with the reason instead of zero', async () => {
  const { buildScheduleSummary } = await import('../apps/hvac-web/src/features/schedules/schedule-summary.ts');
  const schedule: OperatingSchedule = {
    id: '01990000-6000-7000-8000-000000000003',
    tenantId: TENANT_ID,
    siteId: SITE_ID,
    timezone: TIMEZONE,
    name: '商场周计划',
    preCoolLeadMinutes: 30,
    coastDownLagMinutes: 30,
    revision: 1,
    updatedBy: '018f3e00-2000-7000-8000-000000000001',
    updatedAt: '2026-11-01T00:00:00.000Z',
    slots: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, startMinute: 480, endMinute: 1260 })),
  };
  const range = resolveEffectiveRange({ schedule, exceptions: [], startDate: '2026-11-26', dayCount: 14, timezone: TIMEZONE });
  const deviation = {
    id: 'deviation:2026-12-01T14:15:00.000Z',
    kind: 'UNSCHEDULED_RUNNING' as const,
    date: '2026-12-01',
    dayOfWeek: 2,
    startMs: Date.parse('2026-12-01T14:15:00.000Z'),
    endMs: Date.parse('2026-12-01T15:30:00.000Z'),
    startMinute: 1335,
    endMinute: 1410,
    durationMinutes: 75,
    runningDeviceIds: [CHILLER_DEVICE_ID],
    runningDeviceNames: ['冷机 1 号'],
    averagePowerKw: 186,
    maxPowerKw: 198,
  };
  const pending = [{ status: 'PENDING_APPROVAL', startDate: '2026-12-08' }, { status: 'PENDING_APPROVAL', startDate: '2026-12-05' }] as OperatingException[];
  const base = { range, todayDate: '2026-12-02', nowMs: Date.parse('2026-12-02T07:20:00.000Z'), timezone: TIMEZONE, pendingExceptions: pending };

  const read = buildScheduleSummary({ ...base, deviations: [deviation], historyState: 'read' });
  assert.deepEqual(read.status, { tone: 'minor', text: '3 项需要处理：1 段计划外开机待核查，2 条运行例外待审批' });
  assert.deepEqual(
    read.metrics.map((metric) => [metric.label, metric.value, metric.compare]),
    [
      ['现在', '供冷中', '21:00 停机'],
      ['计划外开机', '1.3', '1 段'],
      ['计划外多用电（估算）', '233', '按冷机平均功率估算'],
      ['待审批运行例外', '2', '最早 12-05 生效'],
    ],
  );

  const failed = buildScheduleSummary({ ...base, deviations: [], historyState: 'error', pendingExceptions: [] });
  assert.equal(failed.status.tone, 'warning');
  assert.deepEqual(
    failed.metrics.slice(1, 3).map((metric) => [metric.value, metric.missingReason]),
    [[null, '历史读数读取失败'], [null, '历史读数读取失败']],
  );

  // Looking at another fortnight: no "now" number, and evenings off show the next start.
  const later = buildScheduleSummary({ ...base, todayDate: '2026-12-20', deviations: [], historyState: 'read', pendingExceptions: [] });
  assert.equal(later.metrics[0].key, 'deviation-hours');
  assert.equal(later.status.text, '已过去的日期都按计划运行');
  const evening = buildScheduleSummary({ ...base, nowMs: Date.parse('2026-12-02T14:00:00.000Z'), deviations: [], historyState: 'read', pendingExceptions: [] });
  assert.equal(evening.metrics[0].compare, '下次开机 明天 08:00');
});
