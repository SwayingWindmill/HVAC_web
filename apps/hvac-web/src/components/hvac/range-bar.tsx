import { SeverityMark } from '@/components/severity-mark';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  RANGE_POSITION_LABELS,
  buildRangeBarGeometry,
  classifyRange,
  formatRangeLimits,
  type RangeLimits,
  type RangeSeverity,
} from './range-bar-model';

export interface RangeBarProps {
  readonly value: number | null | undefined;
  /** The normal band; either side may be left open. */
  readonly normal: RangeLimits;
  /** Alarm limits beyond the normal band; outside them the mark escalates from ● to ▲. */
  readonly alarm?: RangeLimits;
  /** Fixed track ends; by default the band is padded by half its width each side. */
  readonly domain?: RangeLimits;
  /** Unit as stored (UCUM code such as `Cel`); shown through the telemetry unit formatter. */
  readonly unit?: string | null;
  readonly precision?: number;
  /** What the reading is, for the accessible name, e.g. "冷冻水出水温度". */
  readonly label: string;
  /** Hide the number when the bar sits under a value that is already printed. */
  readonly showValue?: boolean;
  /** Print the normal band ("6.5–8.0") after the bar. */
  readonly showRange?: boolean;
  readonly className?: string;
}

const VALUE_TONE: Readonly<Record<RangeSeverity, string>> = {
  none: 'text-foreground',
  minor: 'text-warning-text',
  major: 'text-destructive-text',
};

const MARKER_TONE: Readonly<Record<RangeSeverity, string>> = {
  none: 'bg-foreground',
  minor: 'bg-severity-minor',
  major: 'bg-severity-major',
};

/** A reading beside its normal band: a bullet graph in plain markup, quiet while in range. */
export function RangeBar({ value, normal, alarm, domain, unit, precision = 1, label, showValue = true, showRange = true, className }: RangeBarProps) {
  const verdict = classifyRange(value, normal, alarm);
  const geometry = buildRangeBarGeometry(value, normal, domain);
  const unitText = formatTelemetryUnit(unit);
  const format = (n: number) => formatDecimal(n, precision);
  const rangeText = formatRangeLimits(normal, format);
  const valueText = verdict.position === 'missing' || value === null || value === undefined ? '—' : format(value);
  const spoken = [label, valueText, unitText, `正常范围 ${rangeText}`, RANGE_POSITION_LABELS[verdict.position]].filter(Boolean).join(' ');

  return (
    <div data-slot="range-bar" data-position={verdict.position} role="img" aria-label={spoken} className={cn('flex min-w-0 items-center gap-2', className)}>
      {showValue ? (
        <span className={cn('inline-flex shrink-0 items-center gap-1 text-sm leading-5 font-semibold tabular-nums', VALUE_TONE[verdict.severity])}>
          {verdict.severity !== 'none' ? <SeverityMark level={verdict.severity} label="" /> : null}
          {valueText}
          {unitText && valueText !== '—' ? <span className="text-xs font-medium text-subtle-foreground">{unitText}</span> : null}
        </span>
      ) : verdict.severity !== 'none' ? (
        <SeverityMark level={verdict.severity} label="" />
      ) : null}
      <span className="relative h-3 min-w-12 flex-1" aria-hidden="true">
        <span className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-secondary" />
        <span
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-chart-inactive"
          style={{ left: `${geometry.bandStart}%`, width: `${Math.max(0, geometry.bandEnd - geometry.bandStart)}%` }}
        />
        {geometry.marker === null ? null : (
          <span
            className={cn('absolute top-0 h-3 w-0.5 -translate-x-1/2 rounded-full', MARKER_TONE[verdict.severity], geometry.clamped && 'w-1')}
            style={{ left: `${geometry.marker}%` }}
          />
        )}
      </span>
      {showRange ? <span className="shrink-0 font-mono text-[11px] leading-4 text-subtle-foreground tabular-nums">{rangeText}</span> : null}
    </div>
  );
}
