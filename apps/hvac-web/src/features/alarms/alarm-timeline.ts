import { wallTime } from '../../lib/site-time.ts';
import type { Alarm, AlarmSeverity } from './alarm-api';

// The 告警 page's main view (DESIGN.md §5.3, 工作队列 with a time view on top): one lane per device, one bar per
// alarm over the chosen window, so an operator sees which machine raised what, when, and which alarms belong to one
// burst. Pure, so the lane order and clipping are unit-tested.

export type TimelineWindow = '6h' | '24h' | '7d';

export const TIMELINE_WINDOWS: readonly TimelineWindow[] = ['6h', '24h', '7d'];

export const TIMELINE_WINDOW_LABELS: Readonly<Record<TimelineWindow, string>> = { '6h': '6 小时', '24h': '24 小时', '7d': '7 天' };

const WINDOW_MS: Readonly<Record<TimelineWindow, number>> = { '6h': 6 * 3_600_000, '24h': 24 * 3_600_000, '7d': 7 * 86_400_000 };

const SEVERITY_RANK: Readonly<Record<AlarmSeverity, number>> = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3, INFO: 4 };

export interface TimelineSegment {
  readonly alarm: Alarm;
  /** Where the bar starts and ends, as fractions of the window. */
  readonly start: number;
  readonly end: number;
  /** Still active: the bar runs into "now" with no closing edge. */
  readonly open: boolean;
  /** Began before the window: the bar has no opening edge. */
  readonly clippedStart: boolean;
  /** Which stacked row of its lane the bar sits on, so alarms that overlap in time never hide each other. */
  readonly row: number;
}

export interface TimelineLane {
  /** The device, or null for Site-level alarms. */
  readonly deviceId: string | null;
  readonly segments: readonly TimelineSegment[];
  /** Active alarms in this lane that nobody has acknowledged. */
  readonly waiting: number;
  /** How many stacked rows the lane needs. */
  readonly rows: number;
}

/** Alarms on several devices that started within minutes of each other, as fractions of the window. */
export interface TimelineBurst {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly count: number;
}

export interface AlarmTimeline {
  readonly from: number;
  readonly to: number;
  readonly lanes: readonly TimelineLane[];
  /** Devices with alarms in the window that did not fit. */
  readonly hiddenLanes: number;
  readonly bursts: readonly TimelineBurst[];
}

/** One list from several reads of the same alarms; later sources are fresher and win. */
export function mergeAlarms(...sources: readonly (readonly Alarm[] | undefined)[]): Alarm[] {
  const byId = new Map<string, Alarm>();
  for (const source of sources) for (const alarm of source ?? []) byId.set(alarm.alarmId, alarm);
  return [...byId.values()];
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Lanes for the alarms that overlap the window ending at `now`. Lanes with active alarms come first, worst
 * severity first, then the lanes whose latest alarm started most recently; at most `maxLanes` are kept.
 */
export function buildAlarmTimeline(alarms: readonly Alarm[], window: TimelineWindow, now: number, maxLanes = 8): AlarmTimeline {
  const to = now;
  const from = now - WINDOW_MS[window];
  const span = to - from;
  const byDevice = new Map<string | null, TimelineSegment[]>();
  for (const alarm of alarms) {
    const started = Date.parse(alarm.firstOccurredAt);
    const ended = alarm.condition === 'CLEARED' && alarm.clearedAt ? Date.parse(alarm.clearedAt) : to;
    if (!Number.isFinite(started) || ended < from || started > to) continue;
    const key = alarm.deviceId ?? null;
    const segments = byDevice.get(key) ?? [];
    segments.push({
      alarm,
      start: clamp((started - from) / span),
      end: clamp((ended - from) / span),
      open: alarm.condition === 'ACTIVE',
      clippedStart: started < from,
      row: 0,
    });
    byDevice.set(key, segments);
  }

  const lanes = [...byDevice.entries()].map(([deviceId, segments]) => {
    const sorted = stack([...segments].sort((left, right) => left.start - right.start));
    const active = sorted.filter((segment) => segment.open);
    return {
      lane: {
        deviceId,
        segments: sorted,
        rows: Math.max(1, ...sorted.map((segment) => segment.row + 1)),
        waiting: active.filter((segment) => !segment.alarm.acknowledgement).length,
      },
      worst: active.length > 0 ? Math.min(...active.map((segment) => SEVERITY_RANK[segment.alarm.currentSeverity])) : Number.POSITIVE_INFINITY,
      latest: Math.max(...sorted.map((segment) => segment.start)),
    };
  }).sort((left, right) => left.worst - right.worst || right.latest - left.latest);

  const kept = lanes.slice(0, maxLanes).map((entry) => entry.lane);
  return { from, to, lanes: kept, hiddenLanes: Math.max(0, lanes.length - maxLanes), bursts: burstsOf(kept, from, span) };
}

/** A lane stacks at most this many rows; past it, bars share the last row and the lane says how many overlap. */
export const MAX_LANE_ROWS = 3;

/** Puts each bar on the first row whose previous bar has ended, so overlapping alarms sit one above the other. */
function stack(segments: readonly TimelineSegment[]): TimelineSegment[] {
  const rowEnds: number[] = [];
  return segments.map((segment) => {
    let row = rowEnds.findIndex((end) => end <= segment.start);
    if (row === -1) row = Math.min(rowEnds.length, MAX_LANE_ROWS - 1);
    rowEnds[row] = Math.max(rowEnds[row] ?? 0, segment.end);
    return { ...segment, row };
  });
}

/** Alarms that start within this long of the one before chain into one burst. */
export const BURST_GAP_MS = 10 * 60_000;

/**
 * Bursts: alarms on two or more devices that started one after another, each within {@link BURST_GAP_MS} of the
 * previous. The page says only that they started close together, never that one caused the other.
 */
function burstsOf(lanes: readonly TimelineLane[], from: number, span: number): TimelineBurst[] {
  const starts = lanes
    .flatMap((lane) => lane.segments.filter((segment) => !segment.clippedStart).map((segment) => ({ segment, device: lane.deviceId, at: Date.parse(segment.alarm.firstOccurredAt) })))
    .sort((left, right) => left.at - right.at);
  const bursts: (typeof starts)[] = [];
  for (const start of starts) {
    const current = bursts.at(-1);
    if (current && start.at - current.at(-1)!.at <= BURST_GAP_MS) current.push(start);
    else bursts.push([start]);
  }
  return bursts
    .filter((burst) => new Set(burst.map((item) => item.device)).size > 1)
    .map((burst) => ({
      key: burst[0]!.segment.alarm.alarmId,
      start: clamp((burst[0]!.at - from) / span),
      end: clamp((burst.at(-1)!.at - from) / span),
      count: burst.length,
    }));
}

export interface TimelineTick {
  readonly at: number;
  readonly label: string;
}

const TICK_STEP_HOURS: Readonly<Record<TimelineWindow, number>> = { '6h': 1, '24h': 3, '7d': 24 };

/** Axis ticks on Site-local hour boundaries: every hour for 6 hours, every 3 hours for 24, each midnight for 7 days. */
export function timelineTicks(window: TimelineWindow, from: number, to: number, timeZone: string): TimelineTick[] {
  const step = TICK_STEP_HOURS[window];
  const ticks: TimelineTick[] = [];
  for (let instant = Math.ceil(from / 3_600_000) * 3_600_000; instant <= to; instant += 3_600_000) {
    const local = wallTime(new Date(instant), timeZone);
    if (local.minute !== 0 || local.hour % step !== 0) continue;
    ticks.push({
      at: (instant - from) / (to - from),
      label: window === '7d' ? `${local.month}/${local.day}` : `${String(local.hour).padStart(2, '0')}:00`,
    });
  }
  return ticks;
}
