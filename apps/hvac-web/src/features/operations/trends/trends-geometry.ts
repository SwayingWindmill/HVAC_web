import type { GaugeReading } from './trends-model.ts';

/** Sparklines draw in a fixed 1000-wide box stretched to the column; strokes keep their width. */
export const PLOT_WIDTH = 1000;

export interface YScale {
  readonly lo: number;
  readonly hi: number;
  readonly y: (value: number) => number;
}

export function slotX(index: number, count: number): number {
  return count <= 0 ? 0 : ((index + 0.5) / count) * PLOT_WIDTH;
}

/** Fractions 0–1 of the plot width → slot index, or -1 outside. */
export function slotAtFraction(fraction: number, count: number): number {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction >= 1 || count <= 0) return -1;
  return Math.min(count - 1, Math.floor(fraction * count));
}

function finite(values: readonly (number | null | undefined)[]): number[] {
  return values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

/**
 * One y range for a reading: its values, and the limits and setpoint drawn with it, so the normal band
 * never falls off the chart. `withEnvelope` also takes in the min–max band of the large chart.
 */
export function gaugeScale(reading: GaugeReading, height: number, pad: number, withEnvelope = false): YScale {
  const all = [
    ...finite(reading.values),
    ...(withEnvelope ? [...finite(reading.lower), ...finite(reading.upper)] : []),
    ...(reading.limits ? [...finite(reading.limits.min), ...finite(reading.limits.max)] : []),
    ...(reading.setpoint ? finite(reading.setpoint.values) : []),
  ];
  let lo = all.length > 0 ? Math.min(...all) : 0;
  let hi = all.length > 0 ? Math.max(...all) : 1;
  if (hi - lo < 1e-9) {
    const half = Math.max(Math.abs(hi) * 0.05, 0.5);
    lo -= half;
    hi += half;
  }
  const margin = (hi - lo) * 0.08;
  lo -= margin;
  hi += margin;
  const span = height - pad * 2;
  return { lo, hi, y: (value) => pad + ((hi - value) / (hi - lo)) * span };
}

function point(index: number, count: number, y: number): string {
  return `${slotX(index, count).toFixed(1)} ${y.toFixed(1)}`;
}

/** A line that breaks at empty slots instead of bridging them. A lone value becomes a short tick. */
export function linePath(values: readonly (number | null)[], scale: YScale): string {
  const count = values.length;
  let path = '';
  for (let i = 0; i < count; i += 1) {
    const value = values[i];
    if (value === null || value === undefined) continue;
    const startsRun = i === 0 || values[i - 1] === null || values[i - 1] === undefined;
    const endsRun = i === count - 1 || values[i + 1] === null || values[i + 1] === undefined;
    const y = scale.y(value);
    if (startsRun && endsRun) {
      const x = slotX(i, count);
      const half = PLOT_WIDTH / count / 2;
      path += `M${(x - half).toFixed(1)} ${y.toFixed(1)}L${(x + half).toFixed(1)} ${y.toFixed(1)}`;
    } else {
      path += `${startsRun ? 'M' : 'L'}${point(i, count, y)}`;
    }
  }
  return path;
}

/** Closed shapes between two series, one per run of slots where both are present. */
export function bandPath(lower: readonly (number | null)[], upper: readonly (number | null)[], scale: YScale): string {
  const count = lower.length;
  let path = '';
  let run: number[] = [];
  const flush = () => {
    if (run.length > 1) {
      path += `M${run.map((i) => point(i, count, scale.y(upper[i]!))).join('L')}`;
      path += `L${[...run].reverse().map((i) => point(i, count, scale.y(lower[i]!))).join('L')}Z`;
    }
    run = [];
  };
  for (let i = 0; i < count; i += 1) {
    const lo = lower[i];
    const hi = upper[i];
    if (lo === null || lo === undefined || hi === null || hi === undefined) flush();
    else run.push(i);
  }
  flush();
  return path;
}

/** The normal band; an open side reaches the edge of the chart. */
export function limitBandPath(reading: GaugeReading, scale: YScale): string {
  if (!reading.limits) return '';
  const lower = reading.limits.min.map((value, i) =>
    value ?? (reading.limits!.max[i] === null ? null : scale.lo),
  );
  const upper = reading.limits.max.map((value, i) =>
    value ?? (reading.limits!.min[i] === null ? null : scale.hi),
  );
  return bandPath(lower, upper, scale);
}

/** The pieces of the line outside the limits, drawn over it in the warning colour. */
export function outsidePath(reading: GaugeReading, scale: YScale): string {
  const { values, limits } = reading;
  if (!limits) return '';
  const count = values.length;
  const isOut = (i: number) => {
    const value = values[i];
    if (value === null || value === undefined) return false;
    const max = limits.max[i];
    const min = limits.min[i];
    return (max !== null && max !== undefined && value > max) || (min !== null && min !== undefined && value < min);
  };
  let path = '';
  for (let i = 0; i < count; i += 1) {
    if (!isOut(i)) continue;
    const y = scale.y(values[i]!);
    const prev = values[i - 1];
    if (i > 0 && prev !== null && prev !== undefined) {
      path += `M${point(i - 1, count, scale.y(prev))}L${point(i, count, y)}`;
    } else {
      path += `M${point(i, count, y)}`;
    }
    const next = values[i + 1];
    if (i < count - 1 && next !== null && next !== undefined && !isOut(i + 1)) {
      path += `L${point(i + 1, count, scale.y(next))}`;
    }
  }
  return path;
}

/** Runs of empty slots as [startFraction, endFraction] pairs, for the hatched “无数据” blocks. */
export function gapRuns(filled: readonly boolean[]): readonly (readonly [number, number])[] {
  const count = filled.length;
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= count; i += 1) {
    const empty = i < count && !filled[i];
    if (empty && start < 0) start = i;
    if (!empty && start >= 0) {
      runs.push([start / count, i / count]);
      start = -1;
    }
  }
  return runs;
}
