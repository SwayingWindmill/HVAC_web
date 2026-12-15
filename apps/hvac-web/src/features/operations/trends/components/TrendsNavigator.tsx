import { memo, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Panel } from '@/blocks/panel';
import { Button } from '@/components/ui/button';
import { PLOT_WIDTH, bandPath, linePath, type YScale } from '../trends-geometry';
import type { NavigatorSpan } from '../trends-navigator';
import { formatAt } from '../trends-presentation';

const HEIGHT = 44;

export interface NavigatorMark {
  readonly id: string;
  readonly atMs: number;
  readonly tone: 'fault' | 'alarm';
}

function scaleFor(values: readonly (number | null)[]): YScale {
  const present = values.filter((value): value is number => value !== null);
  // Fitted to the data, not to zero: the strip is for spotting when load moved, not how big it is.
  const max = present.length > 0 ? Math.max(...present) : 1;
  const min = present.length > 0 ? Math.min(...present) : 0;
  const pad = (max - min || Math.abs(max) || 1) * 0.15;
  const hi = max + pad;
  const lo = min - pad;
  return { lo, hi, y: (value) => 2 + ((hi - value) / (hi - lo || 1)) * (HEIGHT - 4) };
}

/**
 * A wider stretch of time with the chosen window shaded. Drag to pick a new window, click to move the
 * window there, or step it earlier and later with the arrows. Plant power is drawn as a reference shape.
 */
export const TrendsNavigator = memo(function TrendsNavigator({
  span,
  power,
  powerLabel,
  window,
  marks,
  timezone,
  canShiftLater,
  onSelect,
  onShift,
}: {
  readonly span: NavigatorSpan;
  /** Plant power per slot; null when the site has no plant meter. */
  readonly power: readonly (number | null)[] | null;
  readonly powerLabel: string | null;
  readonly window: { readonly fromMs: number; readonly toMs: number };
  readonly marks: readonly NavigatorMark[];
  readonly timezone: string;
  readonly canShiftLater: boolean;
  readonly onSelect: (startFraction: number, endFraction: number) => void;
  readonly onShift: (direction: -1 | 1) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ readonly start: number; readonly end: number } | null>(null);
  const total = span.toMs - span.fromMs;
  const toFraction = (ms: number) => Math.min(1, Math.max(0, (ms - span.fromMs) / total));
  const multiDay = total > 2 * 86_400_000;

  const shapes = useMemo(() => {
    if (!power) return null;
    const scale = scaleFor(power);
    const floor = power.map((value) => (value === null ? null : scale.lo));
    return { line: linePath(power, scale), area: bandPath(floor, power, scale) };
  }, [power]);

  const ticks = useMemo(() => {
    const count = multiDay ? 5 : 6;
    return Array.from({ length: count + 1 }, (_, i) => {
      const atMs = span.fromMs + (total * i) / count;
      return { key: i, left: (i / count) * 100, label: formatAt(atMs, timezone, true), edge: i === 0 ? 'start' : i === count ? 'end' : 'mid' };
    });
  }, [multiDay, span.fromMs, total, timezone]);

  const fractionAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const shown = drag ?? { start: toFraction(window.fromMs), end: toFraction(window.toMs) };
  const left = Math.min(shown.start, shown.end) * 100;
  const width = Math.max(0.4, Math.abs(shown.end - shown.start) * 100);

  return (
    <Panel aria-label="选择时段" className="flex-row items-center gap-3 px-3 py-2.5">
      <Button variant="ghost" size="icon-sm" aria-label="往前一段" onClick={() => onShift(-1)}>
        <ChevronLeft />
      </Button>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center justify-between gap-2 text-micro text-muted-foreground">
          <span>拖动选区可平移或缩放时段</span>
        </div>
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="拖动选择时段"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(left)}
          aria-valuetext={`${formatAt(window.fromMs, timezone, true)} 至 ${formatAt(window.toMs, timezone, true)}`}
          className="relative h-11 cursor-crosshair touch-none rounded-md bg-muted outline-none select-none focus-visible:ring-3 focus-visible:ring-ring-soft"
          onKeyDown={(ev) => {
            if (ev.key === 'ArrowLeft') {
              ev.preventDefault();
              onShift(-1);
            } else if (ev.key === 'ArrowRight' && canShiftLater) {
              ev.preventDefault();
              onShift(1);
            }
          }}
          onPointerDown={(ev) => {
            if (ev.button !== 0) return;
            ev.currentTarget.setPointerCapture(ev.pointerId);
            const at = fractionAt(ev.clientX);
            setDrag({ start: at, end: at });
          }}
          onPointerMove={(ev) => {
            if (!drag) return;
            setDrag({ start: drag.start, end: fractionAt(ev.clientX) });
          }}
          onPointerUp={(ev) => {
            if (!drag) return;
            const end = fractionAt(ev.clientX);
            const rect = trackRef.current?.getBoundingClientRect();
            const movedPx = Math.abs(end - drag.start) * (rect?.width ?? 0);
            setDrag(null);
            if (movedPx >= 4) {
              onSelect(drag.start, end);
            } else {
              const half = (toFraction(window.toMs) - toFraction(window.fromMs)) / 2;
              onSelect(end - half, end + half);
            }
          }}
          onPointerCancel={() => setDrag(null)}
        >
          {shapes ? (
            <svg viewBox={`0 0 ${PLOT_WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden="true">
              <path d={shapes.area} fill="var(--chart-fill)" />
              <path d={shapes.line} fill="none" stroke="var(--chart-1)" strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
            </svg>
          ) : null}
          {marks.map((mark) => (
            <span
              key={mark.id}
              aria-hidden="true"
              className={mark.tone === 'fault' ? 'absolute inset-y-0 w-0.5 bg-destructive' : 'absolute inset-y-0 w-0.5 bg-severity-major'}
              style={{ left: `${toFraction(mark.atMs) * 100}%` }}
            />
          ))}
          <span
            aria-hidden="true"
            className="absolute inset-y-0 rounded-sm border-x-2 border-primary bg-primary/10"
            style={{ left: `${left}%`, width: `${width}%` }}
          />
        </div>
        <div className="relative h-4 font-mono text-micro text-subtle-foreground tabular-nums" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              key={tick.key}
              className={tick.edge === 'start' ? 'absolute left-0' : tick.edge === 'end' ? 'absolute right-0' : 'absolute -translate-x-1/2'}
              style={tick.edge === 'mid' ? { left: `${tick.left}%` } : undefined}
            >
              {multiDay ? tick.label.slice(0, 5) : tick.label.slice(-5)}
            </span>
          ))}
        </div>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="往后一段" disabled={!canShiftLater} onClick={() => onShift(1)}>
        <ChevronRight />
      </Button>
      <span className="sr-only">{powerLabel ? `背景曲线：${powerLabel}` : '没有总电表，背景不画曲线'}</span>
    </Panel>
  );
});
