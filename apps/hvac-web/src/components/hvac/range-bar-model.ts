// State and geometry for the normal-range bar / bullet graph (DESIGN.md §4.3.3 item 2, §5.4).

/** A closed band; either side may be open (only a lower or only an upper limit). */
export interface RangeLimits {
  readonly min?: number | null;
  readonly max?: number | null;
}

export type RangePosition = 'missing' | 'below' | 'normal' | 'above';

/** Alarm severity keys (operator-format SeverityLevel): minor ● just outside normal, major ▲ beyond the alarm limits. */
export type RangeSeverity = 'none' | 'minor' | 'major';

export interface RangeVerdict {
  readonly position: RangePosition;
  readonly severity: RangeSeverity;
}

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function outside(value: number, limits: RangeLimits | undefined): 'below' | 'above' | null {
  if (!limits) return null;
  if (finite(limits.min) && value < limits.min) return 'below';
  if (finite(limits.max) && value > limits.max) return 'above';
  return null;
}

/** Where a reading sits against its normal band, and how far out it is when it leaves it. */
export function classifyRange(value: number | null | undefined, normal: RangeLimits, alarm?: RangeLimits): RangeVerdict {
  if (!finite(value)) return { position: 'missing', severity: 'none' };
  const side = outside(value, normal);
  if (!side) return { position: 'normal', severity: 'none' };
  return { position: side, severity: outside(value, alarm) ? 'major' : 'minor' };
}

export interface RangeBarGeometry {
  readonly domainMin: number;
  readonly domainMax: number;
  /** Normal band as 0–100 % of the track. */
  readonly bandStart: number;
  readonly bandEnd: number;
  /** Marker position 0–100 %, null when the reading is missing. */
  readonly marker: number | null;
  /** The reading lies beyond the drawn domain and the marker is pinned to an edge. */
  readonly clamped: boolean;
}

const PAD_FRACTION = 0.5;

/**
 * Track domain: the explicit one when given, else the normal band padded by half its width on each side
 * (a one-sided band is padded by its distance to the reading) and widened to keep the reading visible.
 */
export function rangeDomain(value: number | null | undefined, normal: RangeLimits, domain?: RangeLimits): { readonly min: number; readonly max: number } {
  const lowNormal = finite(normal.min) ? normal.min : null;
  const highNormal = finite(normal.max) ? normal.max : null;
  const anchorLow = lowNormal ?? highNormal ?? (finite(value) ? value : 0);
  const anchorHigh = highNormal ?? lowNormal ?? (finite(value) ? value : 0);
  const reference = Math.abs(anchorHigh - anchorLow) || Math.abs(finite(value) ? value - anchorLow : 0) || Math.abs(anchorLow) || 1;
  const pad = reference * PAD_FRACTION;
  let min = finite(domain?.min) ? domain.min : anchorLow - pad;
  let max = finite(domain?.max) ? domain.max : anchorHigh + pad;
  if (finite(value) && !finite(domain?.min)) min = Math.min(min, value - pad * 0.25);
  if (finite(value) && !finite(domain?.max)) max = Math.max(max, value + pad * 0.25);
  if (max <= min) max = min + 1;
  return { min, max };
}

function percent(value: number, min: number, max: number): number {
  const ratio = (value - min) / (max - min);
  return Math.round(Math.min(1, Math.max(0, ratio)) * 10_000) / 100;
}

export function buildRangeBarGeometry(value: number | null | undefined, normal: RangeLimits, domain?: RangeLimits): RangeBarGeometry {
  const { min, max } = rangeDomain(value, normal, domain);
  const bandStart = finite(normal.min) ? percent(normal.min, min, max) : 0;
  const bandEnd = finite(normal.max) ? percent(normal.max, min, max) : 100;
  if (!finite(value)) return { domainMin: min, domainMax: max, bandStart, bandEnd, marker: null, clamped: false };
  return { domainMin: min, domainMax: max, bandStart, bandEnd, marker: percent(value, min, max), clamped: value < min || value > max };
}

export const RANGE_POSITION_LABELS: Readonly<Record<RangePosition, string>> = {
  missing: '无数据',
  below: '偏低',
  normal: '正常',
  above: '偏高',
};

/** "6.5–8.0", "≥ 6.5" or "≤ 8.0" with the caller's number formatter. */
export function formatRangeLimits(normal: RangeLimits, format: (value: number) => string): string {
  const low = finite(normal.min) ? format(normal.min) : null;
  const high = finite(normal.max) ? format(normal.max) : null;
  if (low !== null && high !== null) return `${low}–${high}`;
  if (low !== null) return `≥ ${low}`;
  if (high !== null) return `≤ ${high}`;
  return '—';
}
