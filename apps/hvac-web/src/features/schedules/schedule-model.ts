import type { OperatingException, SiteAssetModel } from '../../api/generated/platformGateway.gen.ts';
import type { DeviceHistoryAggregateBucket } from '../../api/generated/s2Telemetry.gen.ts';
import type { CreateWorkOrderInput, WorkOrder, WorkOrderSourceReference } from '../../api/work-orders.ts';
import type { TrendsSearch } from '../operations/trends/trends-search.ts';
import {
  DAY_OF_WEEK_LABELS,
  formatMinuteOfDay,
  type EffectiveScheduleDay,
  type EffectiveScheduleRange,
  type EffectiveCoolingSlot,
} from './schedule-calendar-model.ts';

export {
  DAY_OF_WEEK_LABELS,
  EXCEPTION_DECISION_LABELS,
  EXCEPTION_KIND_LABELS,
  EXCEPTION_STATUS_LABELS,
  addCalendarDays,
  createClientUuidV7,
  findOverlappingMinuteSlot,
  formatMinuteOfDay,
  mergeWeeklyScheduleSpans,
  mondayOfWeek,
  nextDayOfWeek,
  parseTimeInputToMinute,
  isoDayOfWeek,
  resolveEffectiveRange,
  summarizeWeeklyRule,
  siteLocalDateString,
  splitScheduleSlotDraft,
  validateCoolingSlotRowInput,
} from './schedule-calendar-model.ts';
export type {
  EditableScheduleSpan,
  EffectiveCoolingSlot,
  EffectiveScheduleDay,
  EffectiveScheduleRange,
  WeeklyRuleLine,
  ScheduleSlotDraft,
  ValidatedSlotRowResult,
} from './schedule-calendar-model.ts';

export interface SchedulePlantMonitorTarget {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly assetId: string | null;
  readonly assetName: string;
  readonly role: 'CHILLER' | 'CHILLED_WATER_PUMP';
  readonly keys: readonly string[];
  readonly powerKey: string | null;
  readonly runStateKey: string | null;
  readonly ratedPowerKw: number | null;
  readonly feederAuxiliaryPowerKw?: number | null;
}

export interface ScheduleDeviation {
  readonly id: string;
  readonly kind: 'UNSCHEDULED_RUNNING';
  readonly date: string;
  readonly dayOfWeek: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly durationMinutes: number;
  readonly runningDeviceIds: readonly string[];
  readonly runningDeviceNames: readonly string[];
  readonly averagePowerKw: number | null;
  readonly maxPowerKw: number | null;
}

function readNumericMetadata(meta: Record<string, unknown> | undefined, keys: readonly string[]): number | null {
  if (!meta) return null;
  for (const key of keys) {
    const candidate = meta[key];
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return null;
}

function readPositiveNumberProperty(obj: object | undefined, key: string): number | null {
  if (!obj) return null;
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  const value: unknown = descriptor?.value;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function extractSchedulePlantMonitorTargets(assetModel: SiteAssetModel): SchedulePlantMonitorTarget[] {
  const activeAssets = assetModel.assets.filter((a) => a.status === 'ACTIVE');
  const assetById = new Map(activeAssets.map((a) => [a.id, a]));
  const assetByCode = new Map(activeAssets.map((a) => [a.code.toLowerCase(), a]));
  const assetByDeviceId = new Map<string, (typeof assetModel.assets)[number]>();

  for (const rel of assetModel.relationships) {
    if (rel.status !== 'ACTIVE' || rel.validTo !== null) continue;
    if (rel.fromType === 'DEVICE' && rel.toType === 'ASSET') {
      const asset = assetById.get(rel.toId);
      if (asset) assetByDeviceId.set(rel.fromId, asset);
    } else if (rel.fromType === 'ASSET' && rel.toType === 'DEVICE') {
      const asset = assetById.get(rel.fromId);
      if (asset) assetByDeviceId.set(rel.toId, asset);
    }
  }

  const pointsByDevice = new Map<string, (typeof assetModel.telemetryPoints)[number][]>();
  for (const point of assetModel.telemetryPoints) {
    if (point.status !== 'ACTIVE') continue;
    const list = pointsByDevice.get(point.reportingDeviceId) ?? [];
    list.push(point);
    pointsByDevice.set(point.reportingDeviceId, list);
  }

  const targets: SchedulePlantMonitorTarget[] = [];
  for (const device of assetModel.devices) {
    if (device.status !== 'ACTIVE') continue;
    const asset = assetByDeviceId.get(device.id) ?? assetByCode.get(device.code.toLowerCase());
    const assetType = asset?.assetType ?? '';
    const isChiller = assetType === 'CHILLER' || device.deviceType === 'CHILLER_CONTROLLER';
    const isChilledWaterPump =
      assetType === 'CHILLED_WATER_PUMP' ||
      ((device.deviceType === 'PUMP_CONTROLLER' || device.deviceType === 'PROVISIONAL_READINGS') &&
        device.code.toLowerCase().startsWith('chwp'));

    if (!isChiller && !isChilledWaterPump) continue;

    const points = pointsByDevice.get(device.id) ?? [];
    const powerPoint =
      points.find(
        (p) =>
          p.pointCode === 'power_total' ||
          p.pointCode === 'power' ||
          p.pointCode === 'active_power',
      ) ?? null;
    const runStatePoint = points.find((p) => p.pointCode === 'run_state') ?? null;

    const keys: string[] = [];
    if (powerPoint) keys.push(powerPoint.pointCode);
    if (runStatePoint && !keys.includes(runStatePoint.pointCode)) keys.push(runStatePoint.pointCode);
    if (keys.length === 0) continue;

    const assetRatedPower =
      typeof asset?.ratedPower === 'number' && Number.isFinite(asset.ratedPower) && asset.ratedPower > 0
        ? asset.ratedPower
        : null;
    const ratedPowerKw = isChiller
      ? (assetRatedPower ??
        readNumericMetadata(powerPoint?.sourceMetadata, ['ratedPowerKw', 'ratedPower', 'nominalPowerKw']))
      : null;
    const feederAuxiliaryPowerKw = isChiller
      ? (readPositiveNumberProperty(asset, 'feederAuxiliaryPowerKw') ??
        readNumericMetadata(powerPoint?.sourceMetadata, ['feederAuxiliaryPowerKw']))
      : null;

    targets.push({
      deviceId: device.id,
      deviceName: device.displayName,
      assetId: asset?.id ?? null,
      assetName: asset?.displayName ?? device.displayName.replace(/\s*通信端点$/, ''),
      role: isChiller ? 'CHILLER' : 'CHILLED_WATER_PUMP',
      keys,
      powerKey: powerPoint?.pointCode ?? null,
      runStateKey: runStatePoint?.pointCode ?? null,
      ratedPowerKw,
      ...(feederAuxiliaryPowerKw !== null ? { feederAuxiliaryPowerKw } : {}),
    });
  }

  return targets;
}

function isRunningStateValue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return typeof value === 'string' && value.toUpperCase() === 'RUNNING';
}

function isStateBucketRunning(bucket: DeviceHistoryAggregateBucket | undefined): boolean {
  if (!bucket?.state) return false;
  if (Array.isArray(bucket.state.stateCounts) && bucket.state.stateCounts.length > 0) {
    const runningCount = bucket.state.stateCounts
      .filter((entry) => isRunningStateValue(entry.value))
      .reduce((sum, entry) => sum + entry.count, 0);
    const totalCount = bucket.state.stateCounts.reduce((sum, entry) => sum + entry.count, 0);
    if (totalCount > 0) {
      return runningCount / totalCount >= 0.5;
    }
  }
  return isRunningStateValue(bucket.state.lastValue);
}

const QUARTER_HOUR_MS = 15 * 60_000;
const FALLBACK_CHILLER_RUNNING_MIN_KW = 10;

/** One 15-minute bucket in which at least one monitored chiller or chilled-water pump was running. */
export interface RunningBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly day: EffectiveScheduleDay;
  readonly runningDeviceIds: readonly string[];
  readonly runningDeviceNames: readonly string[];
  readonly totalChillerPowerKw: number | null;
}

/**
 * Every finished 15-minute bucket inside the range where a monitored device was running, by its run state
 * or (for chillers without one) by active power above 10% of rated power.
 */
export function classifyRunningBuckets(input: {
  readonly range: EffectiveScheduleRange;
  readonly targets: readonly SchedulePlantMonitorTarget[];
  readonly bucketsByDevice: ReadonlyMap<string, readonly DeviceHistoryAggregateBucket[]>;
  readonly nowMs: number;
}): RunningBucket[] {
  if (input.targets.length === 0) return [];

  // Index aggregate buckets by `${deviceId}:${telemetryKey}:${bucketStartMs}`
  const indexed = new Map<string, DeviceHistoryAggregateBucket>();
  const candidateStarts = new Set<number>();

  for (const target of input.targets) {
    const buckets = input.bucketsByDevice.get(target.deviceId) ?? [];
    for (const bucket of buckets) {
      const startMs = Date.parse(bucket.periodStart);
      const endMs = Date.parse(bucket.periodEnd);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      if (startMs < input.range.startMs || endMs > input.range.endMs || endMs > input.nowMs) continue;
      indexed.set(`${target.deviceId}:${bucket.telemetryKey}:${startMs}`, bucket);
      candidateStarts.add(startMs);
    }
  }

  const running: RunningBucket[] = [];
  for (const startMs of [...candidateStarts].sort((a, b) => a - b)) {
    const endMs = startMs + QUARTER_HOUR_MS;
    if (endMs > input.nowMs) continue;
    const day = input.range.days.find((d) => startMs >= d.startMs && startMs < d.endMs);
    if (!day) continue;

    const runningIds: string[] = [];
    const runningNames: string[] = [];
    let chillerPowerSum = 0;
    let hasChillerPower = false;

    for (const target of input.targets) {
      const powerBucket = target.powerKey
        ? indexed.get(`${target.deviceId}:${target.powerKey}:${startMs}`)
        : undefined;
      const runStateBucket = target.runStateKey
        ? indexed.get(`${target.deviceId}:${target.runStateKey}:${startMs}`)
        : undefined;

      let isRunning = false;
      const avgPower = powerBucket?.gauge?.average;
      if (target.role === 'CHILLER') {
        const feederAuxKw =
          typeof target.feederAuxiliaryPowerKw === 'number' &&
          Number.isFinite(target.feederAuxiliaryPowerKw) &&
          target.feederAuxiliaryPowerKw > 0
            ? target.feederAuxiliaryPowerKw
            : 0;
        const minKw =
          feederAuxKw +
          (target.ratedPowerKw !== null && target.ratedPowerKw > 0
            ? target.ratedPowerKw * 0.1
            : FALLBACK_CHILLER_RUNNING_MIN_KW);
        if (runStateBucket?.state != null) {
          if (isStateBucketRunning(runStateBucket)) {
            isRunning = true;
            if (typeof avgPower === 'number' && Number.isFinite(avgPower)) {
              chillerPowerSum += avgPower;
              hasChillerPower = true;
            }
          }
        } else if (typeof avgPower === 'number' && Number.isFinite(avgPower) && avgPower >= minKw) {
          isRunning = true;
          chillerPowerSum += avgPower;
          hasChillerPower = true;
        }
      } else if (isStateBucketRunning(runStateBucket)) {
        isRunning = true;
      }

      if (isRunning) {
        runningIds.push(target.deviceId);
        runningNames.push(target.assetName);
      }
    }

    if (runningIds.length > 0) {
      running.push({
        startMs,
        endMs,
        day,
        runningDeviceIds: runningIds,
        runningDeviceNames: runningNames,
        totalChillerPowerKw: hasChillerPower ? chillerPowerSum : null,
      });
    }
  }
  return running;
}

/** The time the plant actually ran on one date, as minutes of that day. */
export interface ActualRunSegment {
  readonly date: string;
  readonly startMinute: number;
  readonly endMinute: number;
}

/** Contiguous running buckets merged per calendar date, for the "actual" line under each day's plan. */
export function buildActualRunSegments(buckets: readonly RunningBucket[]): ActualRunSegment[] {
  const segments: ActualRunSegment[] = [];
  let current: { date: string; dayStartMs: number; startMs: number; endMs: number } | null = null;
  const flush = () => {
    if (!current) return;
    segments.push({
      date: current.date,
      startMinute: Math.max(0, Math.round((current.startMs - current.dayStartMs) / 60_000)),
      endMinute: Math.min(1440, Math.round((current.endMs - current.dayStartMs) / 60_000)),
    });
  };
  for (const bucket of buckets) {
    if (current && current.date === bucket.day.date && current.endMs === bucket.startMs) {
      current.endMs = bucket.endMs;
      continue;
    }
    flush();
    current = { date: bucket.day.date, dayStartMs: bucket.day.startMs, startMs: bucket.startMs, endMs: bucket.endMs };
  }
  flush();
  return segments;
}

export function detectUnscheduledRunningDeviations(input: {
  readonly siteId: string;
  readonly range: EffectiveScheduleRange;
  readonly targets: readonly SchedulePlantMonitorTarget[];
  readonly bucketsByDevice: ReadonlyMap<string, readonly DeviceHistoryAggregateBucket[]>;
  readonly nowMs: number;
  /** Already classified buckets, so a caller that also draws the actual-running line classifies once. */
  readonly runningBuckets?: readonly RunningBucket[];
}): ScheduleDeviation[] {
  // Permitted intervals: [startMs - preCoolLead, endMs + coastDownLag] for every effective slot.
  const preCoolMs = input.range.preCoolLeadMinutes * 60_000;
  const coastDownMs = input.range.coastDownLagMinutes * 60_000;
  const permittedWindows = input.range.days.flatMap((day) =>
    day.effectiveSlots.map((slot) => ({
      startMs: slot.startMs - preCoolMs,
      endMs: slot.endMs + coastDownMs,
    })),
  );
  const isBucketPermitted = (bucketStartMs: number, bucketEndMs: number): boolean =>
    permittedWindows.some((win) => bucketStartMs < win.endMs && bucketEndMs > win.startMs);

  const flagged = (input.runningBuckets ?? classifyRunningBuckets(input)).filter(
    (bucket) => !isBucketPermitted(bucket.startMs, bucket.endMs),
  );

  // Merge contiguous 15m flagged buckets within the same calendar day into a single deviation episode.
  const deviations: ScheduleDeviation[] = [];
  let index = 0;
  while (index < flagged.length) {
    const first = flagged[index];
    let last = first;
    const deviceIds = new Set<string>(first.runningDeviceIds);
    const deviceNames = new Set<string>(first.runningDeviceNames);
    const powers: number[] =
      first.totalChillerPowerKw !== null ? [first.totalChillerPowerKw] : [];

    while (
      index + 1 < flagged.length &&
      flagged[index + 1].day.date === first.day.date &&
      flagged[index + 1].startMs === last.endMs
    ) {
      index += 1;
      last = flagged[index];
      for (const id of last.runningDeviceIds) deviceIds.add(id);
      for (const name of last.runningDeviceNames) deviceNames.add(name);
      if (last.totalChillerPowerKw !== null) powers.push(last.totalChillerPowerKw);
    }

    const startMinute = Math.max(0, Math.round((first.startMs - first.day.startMs) / 60_000));
    const endMinute = Math.min(1440, Math.round((last.endMs - first.day.startMs) / 60_000));
    const avgPower =
      powers.length > 0
        ? Number((powers.reduce((sum, p) => sum + p, 0) / powers.length).toFixed(1))
        : null;
    const maxPower = powers.length > 0 ? Number(Math.max(...powers).toFixed(1)) : null;

    deviations.push({
      id: `deviation:${new Date(first.startMs).toISOString()}`,
      kind: 'UNSCHEDULED_RUNNING',
      date: first.day.date,
      dayOfWeek: first.day.dayOfWeek,
      startMs: first.startMs,
      endMs: last.endMs,
      startMinute,
      endMinute,
      durationMinutes: Math.max(15, endMinute - startMinute),
      runningDeviceIds: [...deviceIds],
      runningDeviceNames: [...deviceNames],
      averagePowerKw: avgPower,
      maxPowerKw: maxPower,
    });
    index += 1;
  }

  return deviations;
}

/**
 * Chiller energy used outside the plan, estimated as average chiller power × duration. Null when the episode
 * was found from run state only and no power was read.
 */
export function estimateDeviationEnergyKwh(deviation: ScheduleDeviation): number | null {
  if (deviation.averagePowerKw === null) return null;
  return (deviation.averagePowerKw * deviation.durationMinutes) / 60;
}

export interface DeviationTotals {
  readonly count: number;
  readonly minutes: number;
  /** Sum over the episodes that have power; null when none has. */
  readonly energyKwh: number | null;
  /** True when some episodes had no power reading, so energyKwh is a lower bound. */
  readonly energyPartial: boolean;
}

export function summarizeDeviations(deviations: readonly ScheduleDeviation[]): DeviationTotals {
  let minutes = 0;
  let energy = 0;
  let withEnergy = 0;
  for (const deviation of deviations) {
    minutes += deviation.durationMinutes;
    const kwh = estimateDeviationEnergyKwh(deviation);
    if (kwh !== null) {
      energy += kwh;
      withEnergy += 1;
    }
  }
  return {
    count: deviations.length,
    minutes,
    energyKwh: withEnergy > 0 ? energy : null,
    energyPartial: withEnergy > 0 && withEnergy < deviations.length,
  };
}

/** What a pending request would do to one date in view: the cooling times it asks for (empty = shut down all day). */
export interface PendingDayChange {
  readonly exception: OperatingException;
  readonly proposedSlots: readonly { readonly startMinute: number; readonly endMinute: number }[];
  /** More pending requests cover the same date; the earliest submitted is shown. */
  readonly otherPendingCount: number;
}

export function pendingChangesByDate(
  range: EffectiveScheduleRange,
  exceptions: readonly OperatingException[],
): ReadonlyMap<string, PendingDayChange> {
  const pending = exceptions
    .filter((item) => item.status === 'PENDING_APPROVAL')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const result = new Map<string, PendingDayChange>();
  for (const day of range.days) {
    const covering = pending.filter((item) => item.startDate <= day.date && day.date <= item.endDate);
    const first = covering[0];
    if (!first) continue;
    result.set(day.date, {
      exception: first,
      proposedSlots:
        first.kind === 'OVERTIME_COOLING'
          ? [...first.replacementSlots]
              .sort((a, b) => a.startMinute - b.startMinute)
              .map((slot) => ({ startMinute: slot.startMinute, endMinute: slot.endMinute }))
          : [],
      otherPendingCount: covering.length - 1,
    });
  }
  return result;
}

export type PlantPlanState =
  | { readonly kind: 'COOLING'; readonly slot: EffectiveCoolingSlot; readonly stopMs: number }
  | { readonly kind: 'OFF'; readonly nextStart: EffectiveCoolingSlot | null };

/**
 * Where "now" sits in the plan: inside a cooling slot (and when it stops, following back-to-back slots across
 * midnight), or outside one (and the next start within the range, if any).
 */
export function resolvePlanState(range: EffectiveScheduleRange, nowMs: number): PlantPlanState {
  const slots = range.days.flatMap((day) => day.effectiveSlots).sort((a, b) => a.startMs - b.startMs);
  const currentIndex = slots.findIndex((slot) => slot.startMs <= nowMs && nowMs < slot.endMs);
  if (currentIndex >= 0) {
    let stopMs = slots[currentIndex].endMs;
    for (let i = currentIndex + 1; i < slots.length && slots[i].startMs === stopMs; i += 1) {
      stopMs = slots[i].endMs;
    }
    return { kind: 'COOLING', slot: slots[currentIndex], stopMs };
  }
  return { kind: 'OFF', nextStart: slots.find((slot) => slot.startMs > nowMs) ?? null };
}

export function buildDeviationTrendsSearch(
  deviation: ScheduleDeviation,
  targets: readonly SchedulePlantMonitorTarget[],
): TrendsSearch {
  const relevant = targets.filter((t) => deviation.runningDeviceIds.includes(t.deviceId));
  const selectedTargets = relevant.length > 0 ? relevant : targets;
  const refs: string[] = [];
  for (const target of selectedTargets) {
    for (const key of target.keys) {
      const ref = `${target.deviceId}:${key}`;
      if (!refs.includes(ref) && refs.length < 8) {
        refs.push(ref);
      }
    }
  }
  const padMs = 30 * 60_000;
  return {
    window: 'custom',
    from: new Date(deviation.startMs - padMs).toISOString(),
    to: new Date(deviation.endMs + padMs).toISOString(),
    granularity: 'QUARTER_HOUR',
    ...(refs.length > 0 ? { points: refs.join(',') } : {}),
    overlays: 'alarms,commands',
  };
}

export function deviationWorkOrderResourceId(siteId: string, deviation: ScheduleDeviation): string {
  return `operating-schedule-deviation:${siteId}:${new Date(deviation.startMs).toISOString()}`;
}

export function buildDeviationWorkOrderDraft(
  siteId: string,
  deviation: ScheduleDeviation,
): {
  readonly initial: Pick<CreateWorkOrderInput, 'title' | 'description' | 'priority'>;
  readonly sourceReferences: WorkOrderSourceReference[];
} {
  const dayLabel = DAY_OF_WEEK_LABELS[deviation.dayOfWeek] ?? '';
  const windowLabel = `${deviation.date}（${dayLabel}）${formatMinuteOfDay(deviation.startMinute)}–${formatMinuteOfDay(deviation.endMinute)}`;
  const devicesText = deviation.runningDeviceNames.join('、') || '冷站主机/冷冻水泵';
  const powerSentence =
    deviation.averagePowerKw !== null
      ? `期间冷水机 15 分钟平均有功功率约 ${deviation.averagePowerKw} kW（峰值 ${deviation.maxPowerKw ?? deviation.averagePowerKw} kW）。`
      : '期间运行状态遥测显示设备持续运行。';

  return {
    initial: {
      title: `计划外开机核查 · ${deviation.date} ${formatMinuteOfDay(deviation.startMinute)}–${formatMinuteOfDay(deviation.endMinute)}`,
      description: [
        `核查时段：${windowLabel}（共 ${deviation.durationMinutes} 分钟，已排除预冷提前窗与停机余冷滞后窗）。`,
        `运行设备：${devicesText}。`,
        powerSentence,
        '请现场核实是否为未登记的加班供冷、自控未按时停机或现场手动启机；若属临时加班供冷，可在「运行计划 → 运行例外」补登运行例外。',
      ].join('\n'),
      priority: 'MEDIUM',
    },
    sourceReferences: [
      {
        domain: 'EXTERNAL',
        resourceId: deviationWorkOrderResourceId(siteId, deviation),
        relationship: 'ORIGIN',
      },
    ],
  };
}

export function findActiveDeviationWorkOrder<
  T extends Pick<WorkOrder, 'workOrderId' | 'status' | 'createdAt' | 'sourceReferences'>,
>(workOrders: readonly T[], siteId: string, deviation: ScheduleDeviation): T | null {
  const expectedRef = deviationWorkOrderResourceId(siteId, deviation);
  const matching = workOrders
    .filter(
      (wo) =>
        wo.status !== 'COMPLETED' &&
        wo.status !== 'CANCELLED' &&
        wo.sourceReferences.some(
          (ref) => ref.domain === 'EXTERNAL' && ref.resourceId === expectedRef,
        ),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return matching[0] ?? null;
}
