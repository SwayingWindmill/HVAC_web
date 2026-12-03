import type { ReactNode } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  EXCEPTION_KIND_LABELS,
  estimateDeviationEnergyKwh,
  formatMinuteOfDay,
  type ActualRunSegment,
  type EffectiveCoolingSlot,
  type EffectiveScheduleDay,
  type EffectiveScheduleRange,
  type PendingDayChange,
  type ScheduleDeviation,
} from '../schedule-model';

// The main view of the schedules page: one row per calendar date around today. Rows up to today show the plan
// with the plant's actual running underneath and any running outside the plan; later rows show the plan and any
// change still waiting for approval. Each row ends with that day's total, or the way to the request.

const AXIS_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24] as const;

function pct(minute: number): string {
  return `${(Math.max(0, Math.min(1440, minute)) / 1440) * 100}%`;
}

function span(startMinute: number, endMinute: number, minPct = 0): { left: string; width: string } {
  const start = Math.max(0, Math.min(1440, startMinute));
  const end = Math.max(start, Math.min(1440, endMinute));
  return { left: pct(start), width: `${Math.max(minPct, ((end - start) / 1440) * 100)}%` };
}

function hours(minutes: number): string {
  return (minutes / 60).toFixed(1);
}

function rangeText(startMinute: number, endMinute: number): string {
  return `${formatMinuteOfDay(startMinute)}–${formatMinuteOfDay(endMinute)}`;
}

export interface ScheduleRangeTimelineProps {
  readonly range: EffectiveScheduleRange;
  readonly todayDate: string;
  readonly nowMinute: number;
  readonly deviations: readonly ScheduleDeviation[];
  readonly actualSegments: readonly ActualRunSegment[];
  /** Whether running history was read for the past rows; false leaves the actual column as "—". */
  readonly historyRead: boolean;
  readonly pendingByDate: ReadonlyMap<string, PendingDayChange>;
  readonly inspectedId: string | undefined;
  readonly onInspect: (id: string) => void;
}

export function ScheduleRangeTimeline({
  range,
  todayDate,
  nowMinute,
  deviations,
  actualSegments,
  historyRead,
  pendingByDate,
  inspectedId,
  onInspect,
}: ScheduleRangeTimelineProps) {
  const firstFutureIndex = range.days.findIndex((day) => day.date > todayDate);
  return (
    <Panel>
      <PanelHeader
        title="计划与实际运行"
        caption={`${range.startDate.slice(5)} 至 ${range.endDate.slice(5)}`}
        action={<Legend />}
        wrap
      />
      <div role="list" aria-label="逐日计划与实际运行" className="flex flex-col">
        <AxisRow />
        {range.days.map((day, index) => {
          const isPast = day.date < todayDate;
          const isToday = day.date === todayDate;
          return (
            <DayRow
              key={day.date}
              day={day}
              range={range}
              tense={isToday ? 'today' : isPast ? 'past' : 'future'}
              startsFuture={index === firstFutureIndex && index > 0}
              nowMinute={isToday ? nowMinute : null}
              deviations={deviations.filter((item) => item.date === day.date)}
              actual={actualSegments.filter((item) => item.date === day.date)}
              historyRead={historyRead}
              pending={pendingByDate.get(day.date) ?? null}
              inspectedId={inspectedId}
              onInspect={onInspect}
            />
          );
        })}
      </div>
    </Panel>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="图例">
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-3 rounded-sm bg-heat-1" aria-hidden="true" />
        计划供冷
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-1 w-3 rounded-full bg-success" aria-hidden="true" />
        实际运行
      </span>
      <span className="inline-flex items-center gap-1.5">
        <SeverityMark level="minor" label="" />
        计划外开机
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-3 rounded-sm border border-dashed border-primary" aria-hidden="true" />
        待审批改动
      </span>
    </div>
  );
}

function AxisRow() {
  return (
    <div className="flex h-7 items-stretch border-b border-divider" aria-hidden="true">
      <div className="w-24 shrink-0" />
      <div className="relative min-w-0 flex-1">
        {/* Labels every six hours: at every three the edge labels touch on a narrow track. */}
        {AXIS_HOURS.filter((hour) => hour % 6 === 0).map((hour) => (
          <span
            key={hour}
            style={{ left: `${(hour / 24) * 100}%` }}
            className={cn(
              'absolute top-1/2 -translate-y-1/2 font-mono text-micro text-subtle-foreground',
              hour === 0 ? 'translate-x-0' : hour === 24 ? '-translate-x-full' : '-translate-x-1/2',
            )}
          >
            {String(hour).padStart(2, '0')}:00
          </span>
        ))}
      </div>
      <div className="flex w-60 shrink-0 items-center justify-end pr-4 text-xs font-medium text-muted-foreground">当天</div>
    </div>
  );
}

type Tense = 'past' | 'today' | 'future';

function DayRow({
  day,
  range,
  tense,
  startsFuture,
  nowMinute,
  deviations,
  actual,
  historyRead,
  pending,
  inspectedId,
  onInspect,
}: {
  readonly day: EffectiveScheduleDay;
  readonly range: EffectiveScheduleRange;
  readonly tense: Tense;
  readonly startsFuture: boolean;
  readonly nowMinute: number | null;
  readonly deviations: readonly ScheduleDeviation[];
  readonly actual: readonly ActualRunSegment[];
  readonly historyRead: boolean;
  readonly pending: PendingDayChange | null;
  readonly inspectedId: string | undefined;
  readonly onInspect: (id: string) => void;
}) {
  const exception = day.approvedException;
  const shutdownId = exception ? `shutdown:${exception.id}:${day.date}` : '';
  const isFullDayShutdown = exception !== null && day.effectiveSlots.length === 0;
  const pendingId = pending ? `exception:${pending.exception.id}` : '';

  return (
    <div
      role="listitem"
      aria-label={`${day.date} ${day.label}`}
      className={cn(
        'flex h-10 items-stretch border-b border-divider last:border-b-0',
        tense === 'today' && 'bg-primary-soft/40',
        startsFuture && 'border-t border-t-primary-line',
      )}
    >
      <div className="flex w-24 shrink-0 items-baseline gap-1.5 self-center pl-4 whitespace-nowrap">
        <span className={cn('text-sm', tense === 'future' ? 'font-medium text-secondary-foreground' : 'font-semibold', tense === 'today' && 'text-primary')}>
          {tense === 'today' ? '今天' : day.label}
        </span>
        <span className="font-mono text-micro text-subtle-foreground">{day.date.slice(5)}</span>
      </div>

      <div className="relative min-w-0 flex-1">
        {AXIS_HOURS.slice(1, -1).map((hour) => (
          <span key={hour} style={{ left: `${(hour / 24) * 100}%` }} className="pointer-events-none absolute inset-y-0 w-px bg-divider" aria-hidden="true" />
        ))}

        {day.effectiveSlots.map((slot) => (
          <GraceWhiskers key={`grace:${slot.id}`} slot={slot} range={range} />
        ))}

        {isFullDayShutdown && exception ? (
          <button
            type="button"
            onClick={() => onInspect(shutdownId)}
            aria-label={`${day.date} ${day.label} ${EXCEPTION_KIND_LABELS[exception.kind]}：${exception.title}（全天停机）`}
            style={span(0, 1440)}
            className={cn(
              'absolute top-2.5 h-5 truncate rounded-sm border border-dashed px-2 text-left text-micro text-muted-foreground transition-colors duration-100 outline-none hover:border-input-hover focus-visible:ring-3 focus-visible:ring-ring-soft',
              inspectedId === shutdownId ? 'border-primary bg-primary-soft' : 'border-border bg-muted',
            )}
          >
            全天停机 · {exception.title}
          </button>
        ) : null}

        {day.effectiveSlots.map((slot) => (
          <SlotButton key={slot.id} slot={slot} day={day} tense={tense} selected={inspectedId === slot.id} onInspect={onInspect} />
        ))}

        {tense !== 'future'
          ? actual.map((segment) => (
              <span
                key={`run:${segment.startMinute}`}
                style={span(segment.startMinute, segment.endMinute)}
                className="pointer-events-none absolute top-7 h-1 rounded-full bg-success"
                aria-hidden="true"
              />
            ))
          : null}

        {deviations.map((deviation) => (
          <DeviationButton key={deviation.id} deviation={deviation} day={day} selected={inspectedId === deviation.id} onInspect={onInspect} />
        ))}

        {pending ? <PendingPreview day={day} pending={pending} selected={inspectedId === pendingId} onInspect={() => onInspect(pendingId)} /> : null}

        {nowMinute !== null ? (
          <span style={{ left: pct(nowMinute) }} className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-primary" aria-hidden="true" />
        ) : null}
      </div>

      <div className="flex w-60 shrink-0 items-center justify-end gap-2 pr-4 pl-3 text-xs whitespace-nowrap text-muted-foreground">
        <DaySummary day={day} tense={tense} deviations={deviations} actual={actual} historyRead={historyRead} nowMinute={nowMinute} pending={pending} onInspectPending={() => onInspect(pendingId)} />
      </div>
    </div>
  );
}

function GraceWhiskers({ slot, range }: { readonly slot: EffectiveCoolingSlot; readonly range: EffectiveScheduleRange }) {
  const preStart = Math.max(0, slot.startMinute - range.preCoolLeadMinutes);
  const lagEnd = Math.min(1440, slot.endMinute + range.coastDownLagMinutes);
  const whisker = 'pointer-events-none absolute top-3 h-1.5 border-y border-dashed border-heat-2';
  return (
    <>
      {preStart < slot.startMinute ? <span style={span(preStart, slot.startMinute)} className={whisker} aria-hidden="true" /> : null}
      {lagEnd > slot.endMinute ? <span style={span(slot.endMinute, lagEnd)} className={whisker} aria-hidden="true" /> : null}
    </>
  );
}

function SlotButton({
  slot,
  day,
  tense,
  selected,
  onInspect,
}: {
  readonly slot: EffectiveCoolingSlot;
  readonly day: EffectiveScheduleDay;
  readonly tense: Tense;
  readonly selected: boolean;
  readonly onInspect: (id: string) => void;
}) {
  const text = rangeText(slot.startMinute, slot.endMinute);
  const crossesMidnight = slot.spanGroupId !== null && (slot.endMinute === 1440 || slot.startMinute === 0);
  const source = slot.source === 'EXCEPTION' ? `例外供冷（${slot.exceptionTitle ?? ''}）` : '常规供冷';
  return (
    <button
      type="button"
      onClick={() => onInspect(slot.id)}
      style={span(slot.startMinute, slot.endMinute, 0.8)}
      aria-label={`${slot.date} ${day.label} ${source} ${text}${crossesMidnight ? '（跨日）' : ''}`}
      title={`${source} ${text}`}
      className={cn(
        'absolute top-2.5 z-10 h-3.5 rounded-sm transition-colors duration-100 outline-none focus-visible:ring-3 focus-visible:ring-ring-soft',
        tense === 'future' ? 'border border-primary-line bg-primary-soft hover:bg-heat-1' : 'bg-heat-1 hover:bg-heat-2',
        slot.source === 'EXCEPTION' && 'border border-primary',
        selected && 'ring-2 ring-primary',
      )}
    />
  );
}

function DeviationButton({
  deviation,
  day,
  selected,
  onInspect,
}: {
  readonly deviation: ScheduleDeviation;
  readonly day: EffectiveScheduleDay;
  readonly selected: boolean;
  readonly onInspect: (id: string) => void;
}) {
  const text = rangeText(deviation.startMinute, deviation.endMinute);
  return (
    <button
      type="button"
      onClick={() => onInspect(deviation.id)}
      style={span(deviation.startMinute, deviation.endMinute, 1.2)}
      aria-label={`计划外开机：${deviation.date} ${day.label} ${text}，运行设备 ${deviation.runningDeviceNames.join('、')}`}
      title={`计划外开机 ${text} · ${deviation.runningDeviceNames.join('、')}`}
      className={cn(
        'absolute top-1.5 z-20 flex h-7 items-center justify-center rounded-sm border-2 border-warning bg-warning-soft transition-colors duration-100 outline-none hover:bg-warning/20 focus-visible:ring-3 focus-visible:ring-ring-soft',
        selected && 'ring-2 ring-warning',
      )}
    >
      <SeverityMark level="minor" label="" />
    </button>
  );
}

function PendingPreview({
  day,
  pending,
  selected,
  onInspect,
}: {
  readonly day: EffectiveScheduleDay;
  readonly pending: PendingDayChange;
  readonly selected: boolean;
  readonly onInspect: () => void;
}) {
  const { exception, proposedSlots } = pending;
  const label = proposedSlots.length === 0
    ? `申请全天停机 · ${exception.title}`
    : `申请改为 ${proposedSlots.map((slot) => rangeText(slot.startMinute, slot.endMinute)).join('、')}`;
  const frame = cn(
    'absolute top-2 z-20 h-4.5 rounded-sm border border-dashed border-primary outline-none transition-colors duration-100 focus-visible:ring-3 focus-visible:ring-ring-soft',
    selected ? 'bg-primary-soft' : 'hover:bg-primary-soft/60',
  );
  const ariaLabel = `${day.date} ${day.label} 待审批：${exception.title}，${label}`;
  if (proposedSlots.length === 0) {
    return (
      <button type="button" onClick={onInspect} aria-label={ariaLabel} style={span(0, 1440)} className={cn(frame, 'bg-background/70 px-2 text-left')}>
        <span className="block truncate text-micro leading-4 text-secondary-foreground">{label}</span>
      </button>
    );
  }
  return (
    <>
      {proposedSlots.map((slot, index) => (
        <button
          key={`${slot.startMinute}-${slot.endMinute}`}
          type="button"
          onClick={onInspect}
          aria-label={index === 0 ? ariaLabel : `${ariaLabel}（第 ${index + 1} 段）`}
          title={label}
          style={span(slot.startMinute, slot.endMinute, 0.8)}
          className={frame}
        />
      ))}
    </>
  );
}

function DaySummary({
  day,
  tense,
  deviations,
  actual,
  historyRead,
  nowMinute,
  pending,
  onInspectPending,
}: {
  readonly day: EffectiveScheduleDay;
  readonly tense: Tense;
  readonly deviations: readonly ScheduleDeviation[];
  readonly actual: readonly ActualRunSegment[];
  readonly historyRead: boolean;
  readonly nowMinute: number | null;
  readonly pending: PendingDayChange | null;
  readonly onInspectPending: () => void;
}): ReactNode {
  if (pending) {
    // A request on a past date still matters: approving it can turn that day's running into planned running.
    const deviationMinutes = deviations.reduce((sum, item) => sum + item.durationMinutes, 0);
    return (
      <>
        {deviationMinutes > 0 ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-warning-text">
            <SeverityMark level="minor" label="" />
            计划外 {hours(deviationMinutes)} 小时
          </span>
        ) : (
          <span className="truncate text-warning-text">待审批{pending.otherPendingCount > 0 ? ` · 另有 ${pending.otherPendingCount} 条` : ''}</span>
        )}
        <Button type="button" variant="outline" size="xs" onClick={onInspectPending} aria-label={`查看 ${day.date} 的待审批申请：${pending.exception.title}`}>
          查看申请
        </Button>
      </>
    );
  }

  const plannedMinutes = day.effectiveSlots.reduce((sum, slot) => sum + slot.endMinute - slot.startMinute, 0);
  if (tense === 'future') {
    return <span>{plannedMinutes > 0 ? `计划 ${hours(plannedMinutes)} 小时` : '停机'}</span>;
  }

  if (deviations.length > 0) {
    const minutes = deviations.reduce((sum, item) => sum + item.durationMinutes, 0);
    const energy = deviations.reduce<number | null>((sum, item) => {
      const kwh = estimateDeviationEnergyKwh(item);
      return kwh === null ? sum : (sum ?? 0) + kwh;
    }, null);
    return (
      <span className="inline-flex items-center gap-1.5 font-medium text-warning-text">
        <SeverityMark level="minor" label="" />
        计划外 {hours(minutes)} 小时{energy !== null ? ` · 约 ${Math.round(energy).toLocaleString('zh-CN')} kWh` : ''}
      </span>
    );
  }

  if (!historyRead) {
    return <span>{plannedMinutes > 0 ? `计划 ${hours(plannedMinutes)} · 实际 —` : '停机'}</span>;
  }
  const actualMinutes = actual.reduce((sum, item) => sum + item.endMinute - item.startMinute, 0);
  if (tense === 'today') {
    const first = actual[0];
    return <span>{first && nowMinute !== null ? `已运行 ${hours(actualMinutes)} 小时 · ${formatMinuteOfDay(first.startMinute)} 起` : '今天尚未运行'}</span>;
  }
  if (plannedMinutes === 0 && actualMinutes === 0) return <span>停机 · 无运行</span>;
  return <span>计划 {hours(plannedMinutes)} · 实际 {hours(actualMinutes)} 小时</span>;
}
