import { memo, useMemo } from 'react';
import { cn } from '@/lib/utils';
import {
  PLOT_WIDTH,
  bandPath,
  gapRuns,
  gaugeScale,
  limitBandPath,
  linePath,
  outsidePath,
} from '../trends-geometry';
import type { GaugeReading, StateReading, TrendStateKind } from '../trends-model';

export const HATCH_ID = 'trends-gap-hatch';

/** Defined once per page; the empty-slot blocks of every row point at it. */
export function GapHatchDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true">
      <defs>
        <pattern id={HATCH_ID} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--border)" strokeWidth="2" />
        </pattern>
      </defs>
    </svg>
  );
}

function GapBlocks({ filled, height }: { readonly filled: readonly boolean[]; readonly height: number }) {
  return (
    <>
      {gapRuns(filled).map(([from, to]) => (
        <rect key={from} x={from * PLOT_WIDTH} y={0} width={(to - from) * PLOT_WIDTH} height={height} fill={`url(#${HATCH_ID})`} />
      ))}
    </>
  );
}

export interface GaugeSparkProps {
  readonly reading: GaugeReading;
  readonly height: number;
  /** The large chart also draws the min–max envelope, grid lines and the comparison period. */
  readonly detailed?: boolean;
  readonly compare?: readonly (number | null)[] | null;
  readonly gridValues?: readonly number[];
}

/** One reading as a line over its normal band; the stretches outside the band are drawn in the warning colour. */
export const GaugeSpark = memo(function GaugeSpark({ reading, height, detailed = false, compare = null, gridValues = [] }: GaugeSparkProps) {
  const pad = detailed ? 10 : 4;
  const shapes = useMemo(() => {
    const scale = gaugeScale(reading, height, pad, detailed);
    return {
      scale,
      limits: limitBandPath(reading, scale),
      envelope: detailed ? bandPath(reading.lower, reading.upper, scale) : '',
      line: linePath(reading.values, scale),
      outside: outsidePath(reading, scale),
      setpoint: reading.setpoint ? linePath(reading.setpoint.values, scale) : '',
      compare: compare ? linePath(compare, scale) : '',
      grid: gridValues.map((value) => ({ value, y: scale.y(value) })),
    };
  }, [compare, detailed, gridValues, height, pad, reading]);
  const filled = useMemo(() => reading.values.map((value) => value !== null), [reading.values]);

  return (
    <svg viewBox={`0 0 ${PLOT_WIDTH} ${height}`} preserveAspectRatio="none" className="block w-full overflow-visible" style={{ height }} aria-hidden="true">
      {shapes.limits ? <path d={shapes.limits} fill="var(--success-soft)" /> : null}
      {shapes.grid.map((line) => (
        <line key={line.value} x1={0} x2={PLOT_WIDTH} y1={line.y} y2={line.y} stroke="var(--chart-grid)" vectorEffect="non-scaling-stroke" />
      ))}
      <GapBlocks filled={filled} height={height} />
      {shapes.envelope ? <path d={shapes.envelope} fill="var(--chart-fill)" /> : null}
      {shapes.compare ? (
        <path d={shapes.compare} fill="none" stroke="var(--chart-5)" strokeWidth={1.25} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      ) : null}
      {shapes.setpoint ? (
        <path d={shapes.setpoint} fill="none" stroke="var(--subtle-foreground)" strokeWidth={1.25} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
      ) : null}
      <path d={shapes.line} fill="none" stroke="var(--chart-1)" strokeWidth={detailed ? 1.75 : 1.25} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      {shapes.outside ? (
        <path d={shapes.outside} fill="none" stroke="var(--severity-major)" strokeWidth={detailed ? 2.5 : 2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      ) : null}
    </svg>
  );
});

/** Shared y labels for the large chart, in HTML so they stay sharp. */
export function useGaugeTicks(reading: GaugeReading, height: number): readonly { readonly value: number; readonly top: number }[] {
  return useMemo(() => {
    const scale = gaugeScale(reading, height, 10, true);
    const step = niceStep((scale.hi - scale.lo) / 4);
    const ticks: { value: number; top: number }[] = [];
    for (let value = Math.ceil(scale.lo / step) * step; value <= scale.hi; value += step) {
      const rounded = Number(value.toPrecision(10));
      ticks.push({ value: rounded, top: scale.y(rounded) });
    }
    return ticks;
  }, [height, reading]);
}

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

const STATE_STYLE: Readonly<Record<TrendStateKind, string>> = {
  RUNNING: 'border-success bg-success-soft text-success-text',
  STOPPED: 'border-dashed border-subtle-foreground bg-muted text-muted-foreground',
  FAULT: 'border-destructive bg-destructive-soft text-destructive-text',
  OTHER: 'border-border bg-secondary text-secondary-foreground',
};

/** Run states as blocks: running green, stopped grey dashed, fault red with “!”. Empty slots stay hatched. */
export const StateStrip = memo(function StateStrip({
  reading,
  fromMs,
  toMs,
}: {
  readonly reading: StateReading;
  readonly fromMs: number;
  readonly toMs: number;
}) {
  const span = Math.max(1, toMs - fromMs);
  const filled = useMemo(() => reading.states.map((state) => state !== null), [reading.states]);
  return (
    <div className="relative h-5">
      <svg viewBox={`0 0 ${PLOT_WIDTH} 20`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden="true">
        <GapBlocks filled={filled} height={20} />
      </svg>
      {reading.segments.map((segment) => {
        const left = ((segment.startMs - fromMs) / span) * 100;
        const width = ((segment.endMs - segment.startMs) / span) * 100;
        return (
          <span
            key={segment.startMs}
            data-state-kind={segment.kind}
            className={cn('absolute inset-y-0 flex items-center overflow-hidden rounded-sm border px-1.5 text-micro whitespace-nowrap', STATE_STYLE[segment.kind])}
            style={{ left: `calc(${left}% + 1px)`, width: `calc(${width}% - 2px)` }}
          >
            {segment.kind === 'FAULT' ? <span className="mr-0.5 font-bold" aria-hidden="true">!</span> : null}
            {width > 8 ? segment.label : null}
          </span>
        );
      })}
    </div>
  );
});
