// State logic for the data freshness label "数据 23:29" (DESIGN.md §4.3.3 item 4).

export type FreshnessState = 'fresh' | 'stale' | 'missing';

export interface FreshnessVerdict {
  readonly state: FreshnessState;
  /** Age in ms; null when there is no usable timestamp. */
  readonly ageMs: number | null;
}

/**
 * Data is stale once it is older than the page's refresh interval plus a grace period (default: one more
 * interval, so a single late push does not flicker the label). A timestamp ahead of the clock counts as fresh.
 */
export function classifyFreshness(observedAt: string | number | Date | null | undefined, nowMs: number, refreshIntervalMs: number, graceMs = refreshIntervalMs): FreshnessVerdict {
  if (observedAt === null || observedAt === undefined || observedAt === '') return { state: 'missing', ageMs: null };
  const ms = observedAt instanceof Date ? observedAt.getTime() : typeof observedAt === 'number' ? observedAt : Date.parse(observedAt);
  if (!Number.isFinite(ms)) return { state: 'missing', ageMs: null };
  const ageMs = Math.max(0, nowMs - ms);
  return { state: ageMs > refreshIntervalMs + Math.max(0, graceMs) ? 'stale' : 'fresh', ageMs };
}

/** "3 分钟前" style age for the stale suffix; minutes below an hour, then hours, then days. */
export function formatFreshnessAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** How often the label re-checks itself: often enough to flip within a tenth of the interval, at most every 5 s. */
export function freshnessTickMs(refreshIntervalMs: number): number {
  return Math.min(60_000, Math.max(5_000, Math.round(refreshIntervalMs / 10)));
}
