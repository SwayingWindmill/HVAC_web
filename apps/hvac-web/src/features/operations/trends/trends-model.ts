import type {
  DeviceHistoryAggregateBucket,
  DeviceHistoryStateAggregate,
} from '../../../api/generated/s2Telemetry.gen.ts';
import { buildTrendPointRef, type TrendCatalog, type TrendPointItem } from './trends-catalog.ts';
import type { TimeSlot } from './timeline.ts';
import type { ResolvedTrendWindow } from './trends-window.ts';

export {
  MAX_TREND_POINTS,
  buildTrendCatalog,
  buildTrendPointRef,
  deriveBuiltInPresets,
  findAllBySourceKey,
  findFirstBySourceKey,
  groupTrendDeviceRequests,
} from './trends-catalog.ts';
export type {
  TrendCatalog,
  TrendNormalRange,
  TrendPointItem,
  TrendPreset,
  TrendPresetId,
} from './trends-catalog.ts';
export {
  DEFAULT_VIEWPORT_MAX_BUCKETS_PER_POINT,
  MAX_TREND_BUCKETS_PER_POINT,
  recommendViewportGranularity,
  resolveTrendWindow,
} from './trends-window.ts';
export type {
  ResolvedTrendWindow,
  TrendWindowPreset,
} from './trends-window.ts';

// ---------------------------------------------------------------------------
// Rules. Each one is a plain number so the page can say exactly why a row moved up.
// ---------------------------------------------------------------------------

/** A reading counts as out of range only when it stays out at least this long in total. */
export const OUTSIDE_MIN_MINUTES = 10;
/** Without a normal range, a supply temperature further than this from its setpoint counts as out of range. */
export const SETPOINT_TOLERANCE_CELSIUS = 1.5;
/** Without a normal range, one step this large against the typical level counts as a sharp change. */
export const JUMP_MIN_RATIO = 0.3;
/** Below this share of filled time slots a reading counts as missing data. */
export const MIN_COVERAGE_RATIO = 0.9;

/** Measured reading → the setpoint it follows. Same device first, then any device. */
const SETPOINT_PAIRS: Readonly<Record<string, string>> = {
  'btu_meter.supply_water_temperature': 'chiller.chilled_water_temperature_setpoint',
  'chiller.leaving_chilled_water_temperature': 'chiller.chilled_water_temperature_setpoint',
};

export type TrendStateKind = 'RUNNING' | 'STOPPED' | 'FAULT' | 'OTHER';

export interface TrendNormalizedState {
  readonly kind: TrendStateKind;
  readonly label: string;
}

export interface TrendStateSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly kind: TrendStateKind;
  readonly label: string;
}

export interface TrendExtreme {
  readonly value: number;
  readonly atMs: number;
}

export interface ReadingLimits {
  /** `normal`: the range set in 系统与设备; `setpoint`: setpoint ± tolerance per slot. */
  readonly basis: 'normal' | 'setpoint';
  readonly min: readonly (number | null)[];
  readonly max: readonly (number | null)[];
}

export interface ReadingOutside {
  readonly minutes: number;
  readonly direction: 'above' | 'below' | 'both';
  readonly firstAtMs: number;
  readonly peak: TrendExtreme;
}

export interface ReadingJump {
  readonly atMs: number;
  /** Signed share of the typical level, e.g. -0.37 for a 37% drop. */
  readonly ratio: number;
}

export interface GaugeReading {
  readonly kind: 'gauge';
  readonly point: TrendPointItem;
  readonly values: readonly (number | null)[];
  readonly lower: readonly (number | null)[];
  readonly upper: readonly (number | null)[];
  readonly setpoint: { readonly point: TrendPointItem; readonly values: readonly (number | null)[] } | null;
  readonly limits: ReadingLimits | null;
  readonly latest: number | null;
  readonly validSlots: number;
  readonly gapCount: number;
  readonly outside: ReadingOutside | null;
  readonly jump: ReadingJump | null;
}

export interface StateTransition {
  readonly atMs: number;
  readonly from: TrendNormalizedState;
  readonly to: TrendNormalizedState;
}

export interface StateReading {
  readonly kind: 'state';
  readonly point: TrendPointItem;
  readonly states: readonly (TrendNormalizedState | null)[];
  readonly segments: readonly TrendStateSegment[];
  readonly latest: TrendNormalizedState | null;
  readonly transitions: readonly StateTransition[];
  readonly hasFault: boolean;
  readonly validSlots: number;
  readonly gapCount: number;
}

export type Reading = GaugeReading | StateReading;

export type ReadingGroupId = 'related' | 'outside' | 'state' | 'jump' | 'missing' | 'steady';

export const READING_GROUP_ORDER: readonly ReadingGroupId[] = ['related', 'outside', 'state', 'jump', 'missing', 'steady'];

export interface ReadingGroup {
  readonly id: ReadingGroupId;
  readonly rows: readonly Reading[];
}

export interface ReadingsModel {
  readonly slots: readonly TimeSlot[];
  readonly groups: readonly ReadingGroup[];
  readonly total: number;
}

export type BucketIndex = ReadonlyMap<string, ReadonlyMap<number, DeviceHistoryAggregateBucket>>;

/** ref → slot start → bucket. `shiftMs` moves a comparison period onto the current axis. */
export function indexBuckets(
  bucketsByDevice: ReadonlyMap<string, readonly DeviceHistoryAggregateBucket[]>,
  shiftMs = 0,
): BucketIndex {
  const index = new Map<string, Map<number, DeviceHistoryAggregateBucket>>();
  for (const [deviceId, buckets] of bucketsByDevice) {
    for (const bucket of buckets) {
      const startMs = Date.parse(bucket.periodStart);
      if (!Number.isFinite(startMs)) continue;
      const ref = buildTrendPointRef(deviceId, bucket.telemetryKey);
      const inner = index.get(ref) ?? new Map<number, DeviceHistoryAggregateBucket>();
      inner.set(startMs + shiftMs, bucket);
      index.set(ref, inner);
    }
  }
  return index;
}

/** The value a gauge shows per slot: the average, or the last value for a setpoint. */
export function gaugeValues(point: TrendPointItem, slots: readonly TimeSlot[], index: BucketIndex): (number | null)[] {
  const byStart = index.get(point.ref);
  return slots.map((slot) => {
    const gauge = byStart?.get(slot.startMs)?.gauge;
    if (!gauge) return null;
    return point.isSetpoint ? gauge.last : gauge.average;
  });
}

export function normalizeDiscreteState(raw: unknown): TrendNormalizedState | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') {
    return raw ? { kind: 'RUNNING', label: '运行' } : { kind: 'STOPPED', label: '停止' };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return raw > 0 ? { kind: 'RUNNING', label: '运行' } : { kind: 'STOPPED', label: '停止' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const upper = trimmed.toUpperCase();
    if (['RUNNING', 'RUN', 'ON', 'TRUE', '1', 'ACTIVE', 'OPEN', 'ENABLED'].includes(upper)) {
      return { kind: 'RUNNING', label: '运行' };
    }
    if (upper === 'STANDBY') return { kind: 'STOPPED', label: '待机' };
    if (['STOPPED', 'STOP', 'OFF', 'FALSE', '0', 'IDLE', 'CLOSED', 'DISABLED'].includes(upper)) {
      return { kind: 'STOPPED', label: '停止' };
    }
    if (['FAULT', 'ERROR', 'ALARM', 'TRIP'].includes(upper)) return { kind: 'FAULT', label: '故障' };
    return { kind: 'OTHER', label: trimmed };
  }
  return null;
}

const STATE_KIND_PRIORITY: Readonly<Record<TrendStateKind, number>> = { FAULT: 3, RUNNING: 2, OTHER: 1, STOPPED: 0 };

/** The state that held most of the slot; ties go to the more serious state, so a short fault is never hidden. */
function dominantState(state: DeviceHistoryStateAggregate): TrendNormalizedState | null {
  const counts = new Map<string, { state: TrendNormalizedState; count: number }>();
  for (const entry of state.stateCounts ?? []) {
    if (entry.count <= 0) continue;
    const norm = normalizeDiscreteState(entry.value);
    if (!norm) continue;
    const key = `${norm.kind}:${norm.label}`;
    counts.set(key, { state: norm, count: (counts.get(key)?.count ?? 0) + entry.count });
  }
  const ranked = [...counts.values()].sort(
    (a, b) => b.count - a.count || STATE_KIND_PRIORITY[b.state.kind] - STATE_KIND_PRIORITY[a.state.kind],
  );
  const fault = ranked.find((item) => item.state.kind === 'FAULT');
  // Any fault sample inside the slot shows the slot as a fault: a 1-minute trip must not vanish in a 1-hour bucket.
  if (fault) return fault.state;
  return ranked[0]?.state ?? normalizeDiscreteState(state.lastValue);
}

function countGaps(filled: readonly boolean[]): number {
  let gaps = 0;
  for (let i = 0; i < filled.length; i += 1) {
    if (!filled[i] && (i === 0 || filled[i - 1])) gaps += 1;
  }
  return gaps;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function findSetpoint(point: TrendPointItem, catalog: Pick<TrendCatalog, 'points'>): TrendPointItem | null {
  const key = SETPOINT_PAIRS[point.sourceKey];
  if (!key) return null;
  const candidates = catalog.points.filter((item) => item.sourceKey === key && item.kind === 'gauge');
  return candidates.find((item) => item.deviceId === point.deviceId) ?? candidates[0] ?? null;
}

function resolveLimits(
  point: TrendPointItem,
  slotCount: number,
  setpoint: GaugeReading['setpoint'],
): ReadingLimits | null {
  if (point.normal) {
    return {
      basis: 'normal',
      min: new Array<number | null>(slotCount).fill(point.normal.min),
      max: new Array<number | null>(slotCount).fill(point.normal.max),
    };
  }
  if (setpoint && point.unit === '°C') {
    return {
      basis: 'setpoint',
      min: setpoint.values.map((value) => (value === null ? null : value - SETPOINT_TOLERANCE_CELSIUS)),
      max: setpoint.values.map((value) => (value === null ? null : value + SETPOINT_TOLERANCE_CELSIUS)),
    };
  }
  return null;
}

function measureOutside(
  slots: readonly TimeSlot[],
  values: readonly (number | null)[],
  lower: readonly (number | null)[],
  upper: readonly (number | null)[],
  limits: ReadingLimits,
): ReadingOutside | null {
  let minutes = 0;
  let above = false;
  let below = false;
  let firstAtMs: number | null = null;
  let peak: TrendExtreme | null = null;
  let peakDistance = 0;
  for (let i = 0; i < slots.length; i += 1) {
    const value = values[i];
    if (value === null || value === undefined) continue;
    const max = limits.max[i];
    const min = limits.min[i];
    const isAbove = max !== null && max !== undefined && value > max;
    const isBelow = min !== null && min !== undefined && value < min;
    if (!isAbove && !isBelow) continue;
    const slot = slots[i]!;
    minutes += (slot.endMs - slot.startMs) / 60_000;
    firstAtMs ??= slot.startMs;
    above ||= isAbove;
    below ||= isBelow;
    const extreme = isAbove ? (upper[i] ?? value) : (lower[i] ?? value);
    const distance = isAbove ? extreme - max! : min! - extreme;
    if (!peak || distance > peakDistance) {
      peak = { value: extreme, atMs: slot.startMs };
      peakDistance = distance;
    }
  }
  if (minutes < OUTSIDE_MIN_MINUTES || firstAtMs === null || !peak) return null;
  return { minutes: Math.round(minutes), direction: above && below ? 'both' : above ? 'above' : 'below', firstAtMs, peak };
}

function measureJump(slots: readonly TimeSlot[], values: readonly (number | null)[]): ReadingJump | null {
  const present = values.filter((value): value is number => value !== null);
  const typical = median(present.map((value) => Math.abs(value)));
  if (typical <= 0) return null;
  let best: ReadingJump | null = null;
  for (let i = 1; i < values.length; i += 1) {
    const previous = values[i - 1];
    const current = values[i];
    if (previous === null || previous === undefined || current === null || current === undefined) continue;
    const ratio = (current - previous) / typical;
    if (Math.abs(ratio) >= JUMP_MIN_RATIO && (!best || Math.abs(ratio) > Math.abs(best.ratio))) {
      best = { atMs: slots[i]!.startMs, ratio };
    }
  }
  return best;
}

export function buildGaugeReading(input: {
  readonly point: TrendPointItem;
  readonly slots: readonly TimeSlot[];
  readonly index: BucketIndex;
  readonly setpointPoint: TrendPointItem | null;
}): GaugeReading {
  const { point, slots, index } = input;
  const byStart = index.get(point.ref);
  const values: (number | null)[] = [];
  const lower: (number | null)[] = [];
  const upper: (number | null)[] = [];
  for (const slot of slots) {
    const gauge = byStart?.get(slot.startMs)?.gauge;
    values.push(gauge ? (point.isSetpoint ? gauge.last : gauge.average) : null);
    lower.push(gauge && !point.isSetpoint ? gauge.minimum : null);
    upper.push(gauge && !point.isSetpoint ? gauge.maximum : null);
  }
  const setpoint = input.setpointPoint
    ? { point: input.setpointPoint, values: gaugeValues(input.setpointPoint, slots, index) }
    : null;
  const limits = resolveLimits(point, slots.length, setpoint);
  const filled = values.map((value) => value !== null);
  const validSlots = filled.filter(Boolean).length;
  const latest = [...values].reverse().find((value): value is number => value !== null) ?? null;
  return {
    kind: 'gauge',
    point,
    values,
    lower,
    upper,
    setpoint,
    limits,
    latest,
    validSlots,
    gapCount: countGaps(filled),
    outside: limits ? measureOutside(slots, values, lower, upper, limits) : null,
    jump: limits || point.isSetpoint ? null : measureJump(slots, values),
  };
}

export function buildStateReading(input: {
  readonly point: TrendPointItem;
  readonly slots: readonly TimeSlot[];
  readonly index: BucketIndex;
}): StateReading {
  const byStart = input.index.get(input.point.ref);
  const states = input.slots.map((slot) => {
    const state = byStart?.get(slot.startMs)?.state;
    return state ? dominantState(state) : null;
  });
  const segments: TrendStateSegment[] = [];
  const transitions: StateTransition[] = [];
  let previous: TrendNormalizedState | null = null;
  input.slots.forEach((slot, i) => {
    const state = states[i];
    if (!state) return;
    const last = segments[segments.length - 1];
    if (last && last.endMs === slot.startMs && last.kind === state.kind && last.label === state.label) {
      segments[segments.length - 1] = { ...last, endMs: slot.endMs };
    } else {
      segments.push({ startMs: slot.startMs, endMs: slot.endMs, kind: state.kind, label: state.label });
    }
    if (previous && (previous.kind !== state.kind || previous.label !== state.label)) {
      transitions.push({ atMs: slot.startMs, from: previous, to: state });
    }
    previous = state;
  });
  const filled = states.map((state) => state !== null);
  return {
    kind: 'state',
    point: input.point,
    states,
    segments,
    latest: [...states].reverse().find((state): state is TrendNormalizedState => state !== null) ?? null,
    transitions,
    hasFault: states.some((state) => state?.kind === 'FAULT'),
    validSlots: filled.filter(Boolean).length,
    gapCount: countGaps(filled),
  };
}

function classify(reading: Reading, slotCount: number): Exclude<ReadingGroupId, 'related'> {
  if (reading.kind === 'gauge') {
    if (reading.outside) return 'outside';
    if (reading.jump) return 'jump';
  } else if (reading.hasFault || reading.transitions.length > 0) {
    return 'state';
  }
  if (slotCount > 0 && reading.validSlots / slotCount < MIN_COVERAGE_RATIO) return 'missing';
  return 'steady';
}

function byDeviceThenLabel(a: Reading, b: Reading): number {
  return (
    a.point.deviceName.localeCompare(b.point.deviceName, 'zh-CN') ||
    (a.kind === b.kind ? 0 : a.kind === 'gauge' ? -1 : 1) ||
    a.point.pointLabel.localeCompare(b.point.pointLabel, 'zh-CN')
  );
}

const GROUP_SORT: Readonly<Record<Exclude<ReadingGroupId, 'related'>, (a: Reading, b: Reading) => number>> = {
  outside: (a, b) =>
    ((b.kind === 'gauge' ? b.outside?.minutes : 0) ?? 0) - ((a.kind === 'gauge' ? a.outside?.minutes : 0) ?? 0) ||
    byDeviceThenLabel(a, b),
  state: (a, b) => {
    const fault = Number(b.kind === 'state' && b.hasFault) - Number(a.kind === 'state' && a.hasFault);
    const moves = (b.kind === 'state' ? b.transitions.length : 0) - (a.kind === 'state' ? a.transitions.length : 0);
    return fault || moves || byDeviceThenLabel(a, b);
  },
  jump: (a, b) =>
    Math.abs((b.kind === 'gauge' ? b.jump?.ratio : 0) ?? 0) - Math.abs((a.kind === 'gauge' ? a.jump?.ratio : 0) ?? 0) ||
    byDeviceThenLabel(a, b),
  missing: (a, b) => a.validSlots - b.validSlots || byDeviceThenLabel(a, b),
  steady: byDeviceThenLabel,
};

/**
 * Every reading of the site over the window, grouped so the ones that need a look come first:
 * linked readings (from an alarm, diagnosis or preset) → out of range → start/stop changes →
 * sharp changes → missing data → the rest. Setpoints that belong to a measured reading are drawn
 * inside that reading instead of as rows of their own.
 */
export function buildReadingsModel(input: {
  readonly catalog: Pick<TrendCatalog, 'points'>;
  readonly window: Pick<ResolvedTrendWindow, 'slots'>;
  readonly bucketsByDevice: ReadonlyMap<string, readonly DeviceHistoryAggregateBucket[]>;
  readonly relatedRefs?: readonly string[];
}): ReadingsModel {
  const { slots } = input.window;
  const index = indexBuckets(input.bucketsByDevice);
  const pairedSetpoints = new Set<string>();
  const setpointFor = new Map<string, TrendPointItem>();
  for (const point of input.catalog.points) {
    if (point.kind !== 'gauge' || point.isSetpoint) continue;
    const setpoint = findSetpoint(point, input.catalog);
    if (setpoint) {
      setpointFor.set(point.ref, setpoint);
      pairedSetpoints.add(setpoint.ref);
    }
  }

  const related = new Set(input.relatedRefs ?? []);
  const buckets = new Map<ReadingGroupId, Reading[]>(READING_GROUP_ORDER.map((id) => [id, []]));
  const relatedRows: Reading[] = [];
  for (const point of input.catalog.points) {
    if (pairedSetpoints.has(point.ref) && !related.has(point.ref)) continue;
    const reading: Reading =
      point.kind === 'gauge'
        ? buildGaugeReading({ point, slots, index, setpointPoint: setpointFor.get(point.ref) ?? null })
        : buildStateReading({ point, slots, index });
    if (related.has(point.ref)) relatedRows.push(reading);
    else buckets.get(classify(reading, slots.length))!.push(reading);
  }

  const relatedOrder = input.relatedRefs ?? [];
  relatedRows.sort((a, b) => relatedOrder.indexOf(a.point.ref) - relatedOrder.indexOf(b.point.ref));
  buckets.set('related', relatedRows);
  for (const id of READING_GROUP_ORDER) {
    if (id !== 'related') buckets.get(id)!.sort(GROUP_SORT[id]);
  }

  const groups = READING_GROUP_ORDER.map((id) => ({ id, rows: buckets.get(id)! })).filter((group) => group.rows.length > 0);
  return { slots, groups, total: groups.reduce((sum, group) => sum + group.rows.length, 0) };
}

/** Where a reading stands at one slot, for the value column; null when the slot is empty. */
export function readingValueAt(reading: Reading, slotIndex: number): number | TrendNormalizedState | null {
  return reading.kind === 'gauge' ? (reading.values[slotIndex] ?? null) : (reading.states[slotIndex] ?? null);
}

export function slotIndexAt(slots: readonly TimeSlot[], atMs: number): number {
  let lo = 0;
  let hi = slots.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slot = slots[mid]!;
    if (atMs < slot.startMs) hi = mid - 1;
    else if (atMs >= slot.endMs) lo = mid + 1;
    else return mid;
  }
  return -1;
}
