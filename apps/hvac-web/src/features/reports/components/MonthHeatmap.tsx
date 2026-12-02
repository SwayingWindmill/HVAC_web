import type { ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { CalendarDay } from '../report-model';

// Electricity by day laid out as the month's calendar (DESIGN.md §5.7 step 4): the shade of a day grows with
// what the plant used, so the busy days and the weekly rhythm show at a glance. One hue, the accent; a day
// without metering is an empty dashed cell, never a pale "0".

const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
const LEVELS = [0.12, 0.3, 0.48, 0.66, 0.84] as const;
/** The accent mixed into the card colour, so the scale works in light and dark alike. */
const shade = (strength: number) => `color-mix(in oklab, var(--chart-1) ${Math.round(strength * 100)}%, var(--card))`;

export function MonthHeatmap({ monthNumber, leading, days, futureFrom, caption, action }: {
  readonly monthNumber: number;
  readonly leading: number;
  readonly days: readonly CalendarDay[];
  /** The first day still to come while the month runs; those cells stay blank. */
  readonly futureFrom?: number;
  readonly caption?: ReactNode;
  readonly action?: ReactNode;
}) {
  const metered = days.filter((day) => day.electricityKWh !== null).map((day) => day.electricityKWh!);
  const low = metered.length ? Math.min(...metered) : 0;
  const high = metered.length ? Math.max(...metered) : 0;
  const strengthOf = (value: number) => (high > low ? LEVELS[0] + ((value - low) / (high - low)) * (LEVELS[4] - LEVELS[0]) : LEVELS[2]);

  return (
    <Panel role="region" aria-label="每日用电" className="break-inside-avoid">
      <PanelHeader title="每日用电" caption={caption} action={action} />
      {metered.length === 0 ? (
        <p className="grid h-72 place-items-center text-sm text-muted-foreground">所选月份暂无日用电计量数据</p>
      ) : (
        <div className="flex flex-1 flex-col gap-3 px-4 pt-3 pb-4">
          <div aria-hidden="true" className="-mb-1.5 grid grid-cols-7 gap-1.5 text-center text-xs text-subtle-foreground">
            {WEEK.map((name) => <span key={name}>{name}</span>)}
          </div>
          <ol aria-label={`${monthNumber} 月每日用电`} className="grid flex-1 auto-rows-fr grid-cols-7 gap-1.5 tabular-nums">
            {Array.from({ length: leading }, (_, index) => <li key={`lead-${index}`} aria-hidden="true" />)}
            {days.map((day) => {
              const future = futureFrom !== undefined && day.day >= futureFrom;
              const value = day.electricityKWh;
              const strength = value === null ? 0 : strengthOf(value);
              const peak = value !== null && value === high;
              const label = `${monthNumber} 月 ${day.day} 日 ${day.weekday}：${value === null ? (future ? '还没到' : '没有计量') : `${formatDecimal(value, 0)} kWh`}${day.cop === null ? '' : ` · COP ${formatDecimal(day.cop, 2)}`}`;
              return (
                <li
                  key={day.day}
                  aria-label={label}
                  title={label}
                  className={cn(
                    'flex min-h-14 min-w-0 flex-col justify-between rounded-md px-2 py-1.5 text-xs',
                    value === null && !future && 'border border-dashed border-divider',
                    future && 'bg-muted/60',
                    peak && 'ring-2 ring-foreground ring-offset-1 ring-offset-card',
                    strength > 0.55 ? 'text-primary-foreground' : 'text-foreground',
                  )}
                  style={value === null ? undefined : { background: shade(strength) }}
                >
                  <span className={cn('leading-none', value === null ? 'text-subtle-foreground' : 'opacity-75')}>{day.day}</span>
                  <span className="truncate leading-none font-semibold">{value === null ? '' : formatDecimal(value, 0)}</span>
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
            <span className="flex items-center gap-1.5">
              少
              {LEVELS.map((level) => <span key={level} className="h-2.5 w-3.5 rounded-sm" style={{ background: shade(level) }} />)}
              多 · kWh
            </span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-3.5 rounded-sm ring-2 ring-foreground" />用电最多</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-3.5 rounded-sm border border-dashed border-muted-foreground" />没有计量</span>
          </div>
        </div>
      )}
    </Panel>
  );
}
