import { memo, useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  TimeSeriesCanvas,
  TimeSeriesTooltipCard,
  type TimeSeriesBand,
  type TimeSeriesLine,
  type TimeSeriesMark,
  type TimeSeriesRegion,
} from '@/components/ui/time-series-canvas';
import { formatCompactTime, formatDecimal, formatTime } from '@/lib/operator-format';
import type { TrendGranularity } from '../timeline';
import type { TrendsHoverStore } from '../trends-hover-store';
import type { TrendGaugeLane, TrendGaugeRow } from '../trends-model';

const NOOP_SUBSCRIBE = () => () => {};
const NULL_HOVER_SNAPSHOT = () => null;
function useTrendsHoverAt(hoverStore?: TrendsHoverStore): number | null {
  return useSyncExternalStore(
    hoverStore ? hoverStore.subscribe : NOOP_SUBSCRIBE,
    hoverStore ? hoverStore.getSnapshot : NULL_HOVER_SNAPSHOT,
    NULL_HOVER_SNAPSHOT,
  );
}

interface LaneColumns {
  readonly x: number[];
  readonly values: (number | null)[][];
  readonly lower: (number | null)[][];
  readonly upper: (number | null)[][];
  readonly compare: (number | null)[][];
}

// One array per series, the column layout the canvas chart draws from.
function laneColumns(rows: readonly TrendGaugeRow[], series: TrendGaugeLane['series']): LaneColumns {
  const make = () => series.map(() => new Array<number | null>(rows.length));
  const columns: LaneColumns = { x: new Array<number>(rows.length), values: make(), lower: make(), upper: make(), compare: make() };
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    columns.x[r] = row.at;
    for (let s = 0; s < series.length; s += 1) {
      const cell = row.values[series[s].ref];
      columns.values[s][r] = cell?.value ?? null;
      columns.lower[s][r] = cell?.band?.[0] ?? null;
      columns.upper[s][r] = cell?.band?.[1] ?? null;
      columns.compare[s][r] = cell?.compareValue ?? null;
    }
  }
  return columns;
}

export interface TrendOverlaySpan {
  readonly id: string;
  readonly fromMs: number;
  readonly toMs: number;
  readonly severity: 'CRITICAL' | 'MAJOR' | 'MINOR' | 'WARNING' | 'INFO';
  readonly label: string;
}

export interface TrendOverlayMark {
  readonly id: string;
  readonly atMs: number;
  readonly label: string;
}

const SEVERITY_FILL: Readonly<Record<TrendOverlaySpan['severity'], string>> = {
  CRITICAL: 'var(--severity-critical)',
  MAJOR: 'var(--severity-major)',
  MINOR: 'var(--severity-minor)',
  WARNING: 'var(--severity-warning)',
  INFO: 'var(--severity-info)',
};

function formatAxisTick(atMs: number, granularity: TrendGranularity, timezone: string): string {
  const iso = new Date(atMs).toISOString();
  if (granularity === 'DAY' || granularity === 'HOUR') {
    return formatCompactTime(iso, timezone);
  }
  return formatTime(iso, timezone).slice(-5);
}

const LaneHeaderReadout = memo(function LaneHeaderReadout({
  lane,
  showCompare,
  compareLabel,
  hoverStore,
}: {
  readonly lane: TrendGaugeLane;
  readonly showCompare: boolean;
  readonly compareLabel: string;
  readonly hoverStore?: TrendsHoverStore;
}) {
  const hoverAt = useTrendsHoverAt(hoverStore);
  const hoveredRow =
    hoverAt !== null
      ? lane.rows.find((row) => hoverAt >= row.at && hoverAt < row.endMs)
      : undefined;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <span className="font-semibold text-foreground">{lane.title}</span>
      <div className="ml-auto flex flex-wrap items-center gap-x-3.5 gap-y-1 text-muted-foreground">
        {lane.series.map((s) => {
          const hoveredCell = hoveredRow?.values[s.ref];
          return (
            <span key={s.ref} className="inline-flex items-center gap-1.5">
              <span
                className={
                  s.isSetpoint
                    ? 'h-0.5 w-3 border-t-2 border-dashed'
                    : 'h-2 w-2.5 rounded-[2px]'
                }
                style={
                  s.isSetpoint
                    ? { borderColor: s.colorVar }
                    : { backgroundColor: s.colorVar }
                }
                aria-hidden="true"
              />
              <span className="text-foreground/90">{s.label}</span>
              {s.isSetpoint ? (
                <span className="text-[11px] text-muted-foreground">(设定)</span>
              ) : null}
              {hoveredRow ? (
                <span className="font-mono font-medium text-foreground tabular-nums">
                  {hoveredCell?.value !== null && hoveredCell?.value !== undefined
                    ? `${formatDecimal(hoveredCell.value, s.precision)}${s.unit ? ` ${s.unit}` : ''}`
                    : '—'}
                </span>
              ) : null}
            </span>
          );
        })}
        {showCompare ? (
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-0.5 w-3 border-t border-dashed"
              style={{ borderColor: 'var(--chart-5)' }}
              aria-hidden="true"
            />
            <span>{compareLabel}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
});

const LaneCanvasPlot = memo(function LaneCanvasPlot({
  lane,
  fromMs,
  toMs,
  granularity,
  timezone,
  showCompare,
  compareLabel,
  alarmSpans,
  commandMarks,
  hoverStore,
}: {
  readonly lane: TrendGaugeLane;
  readonly fromMs: number;
  readonly toMs: number;
  readonly granularity: TrendGranularity;
  readonly timezone: string;
  readonly showCompare: boolean;
  readonly compareLabel: string;
  readonly alarmSpans: readonly TrendOverlaySpan[];
  readonly commandMarks: readonly TrendOverlayMark[];
  readonly hoverStore?: TrendsHoverStore;
}) {
  const columns = useMemo(() => laneColumns(lane.rows, lane.series), [lane.rows, lane.series]);
  const lines = useMemo<TimeSeriesLine[]>(() => {
    const compare: TimeSeriesLine[] = showCompare
      ? lane.series.map((s, index) => ({
          key: `${s.ref}-compare`,
          label: `${s.label} ${compareLabel}`,
          color: lane.series.length === 1 ? 'var(--chart-5)' : s.colorVar,
          opacity: lane.series.length === 1 ? 0.9 : 0.45,
          width: 1.25,
          dash: [3, 3],
          curve: s.isSetpoint ? 'step' : 'smooth',
          values: columns.compare[index],
        }))
      : [];
    const current: TimeSeriesLine[] = lane.series.map((s, index) => ({
      key: s.ref,
      label: s.label,
      color: s.colorVar,
      width: s.isSetpoint ? 1.5 : 2,
      dash: s.isSetpoint ? [6, 3] : undefined,
      curve: s.isSetpoint ? 'step' : 'smooth',
      values: columns.values[index],
    }));
    return [...compare, ...current];
  }, [columns, compareLabel, lane.series, showCompare]);
  const bands = useMemo<TimeSeriesBand[]>(
    () =>
      lane.series.flatMap((s, index) =>
        s.isSetpoint
          ? []
          : [{ key: `${s.ref}-band`, color: s.colorVar, opacity: 0.12, lower: columns.lower[index], upper: columns.upper[index] }],
      ),
    [columns, lane.series],
  );
  const regions = useMemo<TimeSeriesRegion[]>(
    () => alarmSpans.map((span) => ({ key: span.id, fromMs: span.fromMs, toMs: span.toMs, color: SEVERITY_FILL[span.severity], opacity: 0.11 })),
    [alarmSpans],
  );
  const marks = useMemo<TimeSeriesMark[]>(
    () => commandMarks.map((mark) => ({ key: mark.id, atMs: mark.atMs, color: 'var(--primary)', dash: [3, 3], opacity: 0.75 })),
    [commandMarks],
  );
  const xDomain = useMemo<readonly [number, number]>(() => [fromMs, toMs], [fromMs, toMs]);
  const formatTickX = useCallback((val: number) => formatAxisTick(val, granularity, timezone), [granularity, timezone]);
  const formatTickY = useCallback((val: number) => formatDecimal(val, lane.unit === 'm³/h' ? 0 : 1), [lane.unit]);
  const handleHover = useCallback((atMs: number | null) => hoverStore?.setHoverAt(atMs), [hoverStore]);

  const renderTooltip = useCallback(
    (index: number) => {
      const row = lane.rows[index];
      if (!row) return null;
      const startText = formatCompactTime(new Date(row.at).toISOString(), timezone);
      const endClock = formatTime(new Date(row.endMs).toISOString(), timezone).slice(-5);

      return (
        <TimeSeriesTooltipCard title={`${startText}–${endClock}`} className="min-w-52">
          {lane.series.map((s) => {
            const cell = row.values[s.ref];
            const unitSuffix = s.unit ? ` ${s.unit}` : '';
            return (
              <div key={s.ref} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <span
                      className="size-2 rounded-[2px]"
                      style={{ backgroundColor: s.colorVar }}
                      aria-hidden="true"
                    />
                    {s.label}
                  </span>
                  <span className="font-medium tabular-nums">
                    {cell?.value !== null && cell?.value !== undefined
                      ? `${formatDecimal(cell.value, s.precision)}${unitSuffix}`
                      : '该时段无读数'}
                  </span>
                </div>
                {cell?.band && cell.band[0] !== cell.band[1] ? (
                  <p className="pl-3.5 text-[11px] text-muted-foreground tabular-nums">
                    范围 {formatDecimal(cell.band[0], s.precision)}–
                    {formatDecimal(cell.band[1], s.precision)}
                    {unitSuffix}
                  </p>
                ) : null}
                {showCompare && cell?.compareValue !== null && cell?.compareValue !== undefined ? (
                  <p className="pl-3.5 text-[11px] text-muted-foreground tabular-nums">
                    {compareLabel} {formatDecimal(cell.compareValue, s.precision)}
                    {unitSuffix}
                  </p>
                ) : null}
              </div>
            );
          })}
        </TimeSeriesTooltipCard>
      );
    },
    [compareLabel, lane.rows, lane.series, showCompare, timezone],
  );

  return (
    <TimeSeriesCanvas
      aria-label={`${lane.title}趋势图`}
      x={columns.x}
      lines={lines}
      bands={bands}
      regions={regions}
      marks={marks}
      xDomain={xDomain}
      timeZone={timezone}
      formatX={formatTickX}
      formatY={formatTickY}
      height={210}
      yAxisWidth={48}
      cursorStore={hoverStore}
      onHover={handleHover}
      renderTooltip={renderTooltip}
    />
  );
});

export const TrendsChartStack = memo(function TrendsChartStack({
  lanes,
  fromMs,
  toMs,
  granularity,
  timezone,
  showCompare,
  compareLabel,
  alarmSpans = [],
  commandMarks = [],
  hoverStore,
}: {
  readonly lanes: readonly TrendGaugeLane[];
  readonly fromMs: number;
  readonly toMs: number;
  readonly granularity: TrendGranularity;
  readonly timezone: string;
  readonly showCompare: boolean;
  readonly compareLabel: string;
  readonly alarmSpans?: readonly TrendOverlaySpan[];
  readonly commandMarks?: readonly TrendOverlayMark[];
  readonly hoverStore?: TrendsHoverStore;
}) {
  return (
    <div className="flex flex-col divide-y divide-divider">
      {lanes.map((lane) => (
        <section
          key={lane.id}
          role="region"
          aria-label={lane.title}
          className="flex flex-col gap-2 px-5 py-3.5"
        >
          <LaneHeaderReadout
            lane={lane}
            showCompare={showCompare}
            compareLabel={compareLabel}
            hoverStore={hoverStore}
          />
          <LaneCanvasPlot
            lane={lane}
            fromMs={fromMs}
            toMs={toMs}
            granularity={granularity}
            timezone={timezone}
            showCompare={showCompare}
            compareLabel={compareLabel}
            alarmSpans={alarmSpans}
            commandMarks={commandMarks}
            hoverStore={hoverStore}
          />
        </section>
      ))}
    </div>
  );
});
