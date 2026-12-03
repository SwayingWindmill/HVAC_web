import type { TrendGranularity } from './timeline.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface NavigatorSpan {
  readonly fromMs: number;
  readonly toMs: number;
  readonly granularity: TrendGranularity;
  /** Selections snap to this step. */
  readonly snapMs: number;
}

/**
 * The strip above the readings: a wider stretch of time around the window, so the operator can see
 * what came before and after and drag a new window. Four times the window, at least a day, at most 30 days.
 */
export function resolveNavigatorSpan(window: { readonly fromMs: number; readonly toMs: number }, nowMs: number): NavigatorSpan {
  const length = window.toMs - window.fromMs;
  const span = Math.min(30 * DAY_MS, Math.max(DAY_MS, length * 4));
  const granularity: TrendGranularity = span <= 2 * DAY_MS ? 'QUARTER_HOUR' : 'HOUR';
  const step = granularity === 'QUARTER_HOUR' ? 15 * MINUTE_MS : HOUR_MS;
  const latest = Math.ceil(nowMs / step) * step;
  let toMs = Math.min(latest, Math.ceil((window.toMs + (span - length) / 3) / step) * step);
  toMs = Math.max(toMs, Math.ceil(window.toMs / step) * step);
  let fromMs = toMs - span;
  if (fromMs > window.fromMs) fromMs = Math.floor(window.fromMs / step) * step;
  return { fromMs, toMs, granularity, snapMs: span <= 2 * DAY_MS ? 5 * MINUTE_MS : HOUR_MS };
}

/** A dragged range in the strip → a window: snapped, at least 15 minutes, never past now. */
export function selectionToWindow(
  span: NavigatorSpan,
  startFraction: number,
  endFraction: number,
  nowMs: number,
): { readonly fromMs: number; readonly toMs: number } {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const at = (fraction: number) => span.fromMs + clamp(fraction) * (span.toMs - span.fromMs);
  let fromMs = Math.floor(at(Math.min(startFraction, endFraction)) / span.snapMs) * span.snapMs;
  let toMs = Math.ceil(at(Math.max(startFraction, endFraction)) / span.snapMs) * span.snapMs;
  const minimum = Math.max(15 * MINUTE_MS, span.snapMs);
  if (toMs - fromMs < minimum) toMs = fromMs + minimum;
  if (toMs > nowMs) {
    const shift = toMs - Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
    toMs -= shift;
    fromMs -= shift;
  }
  return { fromMs, toMs };
}

/** Move the window by its own length, earlier (-1) or later (+1); later stops at now. */
export function shiftWindow(
  window: { readonly fromMs: number; readonly toMs: number },
  direction: -1 | 1,
  nowMs: number,
): { readonly fromMs: number; readonly toMs: number } | null {
  const length = window.toMs - window.fromMs;
  let fromMs = window.fromMs + direction * length;
  let toMs = window.toMs + direction * length;
  const latest = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS;
  if (direction === 1) {
    if (window.toMs >= latest) return null;
    if (toMs > latest) {
      toMs = latest;
      fromMs = latest - length;
    }
  }
  return { fromMs, toMs };
}
