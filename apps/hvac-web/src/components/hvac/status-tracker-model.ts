// State logic for the status tracker: one cell per time slot (DESIGN.md §4.3.3 item 5).
// Used for gateway online coverage and telemetry data gaps; Tremor's tracker is the reference, not a dependency.

import { getDateTimeFormatter } from '../../lib/operator-format.ts';

export type TrackerSubject = 'gateway' | 'data';

/** ok = fully covered, partial = some coverage, down = none, pending = slot has not started yet. */
export type TrackerStatus = 'ok' | 'partial' | 'down' | 'pending';

export const TRACKER_STATUS_LABELS: Readonly<Record<TrackerSubject, Readonly<Record<TrackerStatus, string>>>> = {
  gateway: { ok: '在线', partial: '部分时间离线', down: '离线', pending: '未到' },
  data: { ok: '数据完整', partial: '部分缺数据', down: '缺数据', pending: '未到' },
};

export interface TimeInterval {
  readonly start: number;
  readonly end: number;
}

export interface TrackerCell {
  readonly start: number;
  readonly end: number;
  readonly status: TrackerStatus;
  /** Covered share of the elapsed part of the slot, 0–1; null for a pending slot. */
  readonly coverage: number | null;
}

export interface BuildTrackerInput {
  readonly from: number;
  readonly to: number;
  readonly slotMs: number;
  /** When the gateway was online, or when data was present; may overlap and be unsorted. */
  readonly covered: readonly TimeInterval[];
  readonly now: number;
  /** Coverage at or above this counts as ok (absorbs sampling jitter at slot edges). */
  readonly okAtLeast?: number;
}

/** Sorted, merged, non-empty intervals. */
export function mergeIntervals(intervals: readonly TimeInterval[]): TimeInterval[] {
  const sorted = intervals.filter((i) => Number.isFinite(i.start) && Number.isFinite(i.end) && i.end > i.start).sort((a, b) => a.start - b.start);
  const merged: TimeInterval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, interval.end) };
    else merged.push({ start: interval.start, end: interval.end });
  }
  return merged;
}

export function buildTrackerCells({ from, to, slotMs, covered, now, okAtLeast = 0.98 }: BuildTrackerInput): TrackerCell[] {
  if (!(slotMs > 0) || !(to > from)) return [];
  const merged = mergeIntervals(covered);
  const cells: TrackerCell[] = [];
  let cursor = 0;
  for (let start = from; start < to; start += slotMs) {
    const end = Math.min(start + slotMs, to);
    const elapsedEnd = Math.min(end, now);
    if (elapsedEnd <= start) {
      cells.push({ start, end, status: 'pending', coverage: null });
      continue;
    }
    while (cursor < merged.length && merged[cursor]!.end <= start) cursor += 1;
    let coveredMs = 0;
    for (let i = cursor; i < merged.length && merged[i]!.start < elapsedEnd; i += 1) {
      coveredMs += Math.max(0, Math.min(merged[i]!.end, elapsedEnd) - Math.max(merged[i]!.start, start));
    }
    const coverage = Math.min(1, coveredMs / (elapsedEnd - start));
    const status: TrackerStatus = coverage >= okAtLeast ? 'ok' : coverage <= 0 ? 'down' : 'partial';
    cells.push({ start, end, status, coverage: Math.round(coverage * 1000) / 1000 });
  }
  return cells;
}

export interface TrackerSummary {
  readonly counts: Readonly<Record<TrackerStatus, number>>;
  /** Runs of consecutive partial/down cells: what an operator calls "缺 N 段". */
  readonly incidents: number;
}

/** The strip in one phrase: "全部在线" / "离线 2 段", "数据完整" / "缺 3 段数据". */
export function trackerSummaryText(subject: TrackerSubject, summary: TrackerSummary): string {
  if (summary.incidents === 0) return subject === 'gateway' ? '全部在线' : '数据完整';
  return subject === 'gateway' ? `离线 ${summary.incidents} 段` : `缺 ${summary.incidents} 段数据`;
}

export function summarizeTracker(cells: readonly TrackerCell[]): TrackerSummary {
  const counts: Record<TrackerStatus, number> = { ok: 0, partial: 0, down: 0, pending: 0 };
  let incidents = 0;
  let inIncident = false;
  for (const cell of cells) {
    counts[cell.status] += 1;
    const bad = cell.status === 'partial' || cell.status === 'down';
    if (bad && !inIncident) incidents += 1;
    inIncident = bad;
  }
  return { counts, incidents };
}

/** "11/30 10:00–10:15" within a day, "11/30" for whole-day slots; site time zone. */
export function formatTrackerSlot(start: number, end: number, timeZone: string): string {
  const clock = getDateTimeFormatter('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
  const day = getDateTimeFormatter('zh-CN', { timeZone, month: '2-digit', day: '2-digit' });
  if (end - start >= 86_400_000) return `${day.format(new Date(start))}`;
  return `${day.format(new Date(start))} ${clock.format(new Date(start))}–${clock.format(new Date(end))}`;
}
