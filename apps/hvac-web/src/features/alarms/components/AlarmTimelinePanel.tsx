import { memo } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatTime } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import { SEVERITY_COLORS, SEVERITY_LABELS, SEVERITY_LEVEL, SEVERITY_ORDER, alarmStatusLabel } from '../alarm-presentation';
import {
  MAX_LANE_ROWS,
  TIMELINE_WINDOWS,
  TIMELINE_WINDOW_LABELS,
  type AlarmTimeline,
  type TimelineSegment,
  type TimelineTick,
  type TimelineWindow,
} from '../alarm-timeline';

// Bars are 12px tall, 4px apart; a lane holds as many rows as its overlapping alarms need.
const BAR_PX = 12;
const ROW_PX = 16;
const laneHeight = (rows: number) => Math.max(32, 16 + rows * ROW_PX - (ROW_PX - BAR_PX));
// A bar never shrinks below this, so a one-minute alarm in a 7-day window can still be seen and clicked.
const MIN_BAR_PX = 6;

function Segment({ segment, selected, timeZone, onSelect }: {
  readonly segment: TimelineSegment;
  readonly selected: boolean;
  readonly timeZone: string;
  readonly onSelect: (alarmId: string) => void;
}) {
  const { alarm } = segment;
  const color = SEVERITY_COLORS[alarm.currentSeverity];
  const suppressed = alarm.condition === 'ACTIVE' && Boolean(alarm.suppression);
  const when = `${formatTime(alarm.firstOccurredAt, timeZone)} 起${alarm.clearedAt ? `，${formatTime(alarm.clearedAt, timeZone)} 恢复` : '，尚未恢复'}`;
  return (
    <button
      type="button"
      onClick={() => onSelect(alarm.alarmId)}
      aria-label={`${SEVERITY_LABELS[alarm.currentSeverity]} · ${alarm.title} · ${alarmStatusLabel(alarm)}`}
      title={`${alarm.title}\n${when}`}
      className={cn(
        'absolute h-3 rounded-sm outline-none transition-opacity duration-100 hover:opacity-100 focus-visible:ring-3 focus-visible:ring-ring-soft',
        segment.open && 'rounded-r-none',
        segment.clippedStart && 'rounded-l-none',
        alarm.condition === 'CLEARED' ? 'opacity-40' : 'opacity-90',
        selected && 'opacity-100 ring-2 ring-primary ring-offset-1 ring-offset-card',
      )}
      style={{
        top: `${8 + segment.row * ROW_PX}px`,
        left: `${segment.start * 100}%`,
        width: `max(${MIN_BAR_PX}px, ${(segment.end - segment.start) * 100}%)`,
        background: suppressed
          ? `repeating-linear-gradient(135deg, ${color} 0 3px, transparent 3px 6px)`
          : color,
      }}
    />
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {SEVERITY_ORDER.map((severity) => (
        <span key={severity} className="inline-flex items-center gap-1">
          <SeverityMark level={SEVERITY_LEVEL[severity]} label="" />
          {SEVERITY_LABELS[severity]}
        </span>
      ))}
      <span aria-hidden="true">·</span>
      <span>淡色为已恢复，斜纹为已抑制，右端开口为尚未恢复</span>
    </div>
  );
}

/** One lane per device over the chosen window: which machine raised what, when, and which alarms started together. */
export const AlarmTimelinePanel = memo(function AlarmTimelinePanel({
  timeline,
  ticks,
  window,
  onWindowChange,
  deviceName,
  selectedId,
  onSelect,
  timeZone,
  isPending,
}: {
  readonly timeline: AlarmTimeline;
  readonly ticks: readonly TimelineTick[];
  readonly window: TimelineWindow;
  readonly onWindowChange: (window: TimelineWindow) => void;
  readonly deviceName: (deviceId: string | null) => string;
  readonly selectedId: string | undefined;
  readonly onSelect: (alarmId: string) => void;
  readonly timeZone: string;
  readonly isPending: boolean;
}) {
  return (
    <Panel role="region" aria-label="告警时间轴">
      <PanelHeader
        title="各设备告警时间轴"
        caption={`近 ${TIMELINE_WINDOW_LABELS[window]} · 按设备`}
        action={(
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={window}
            aria-label="时间范围"
            onValueChange={(value) => { if (isOneOf(TIMELINE_WINDOWS, value)) onWindowChange(value); }}
          >
            {TIMELINE_WINDOWS.map((option) => (
              <ToggleGroupItem key={option} value={option} className="px-2.5">{TIMELINE_WINDOW_LABELS[option]}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      />
      <div className="flex flex-col gap-3 px-4 pt-2 pb-3">
        {isPending ? (
          <Skeleton className="h-48 rounded-lg" />
        ) : timeline.lanes.length === 0 ? (
          <p className="flex h-32 items-center justify-center text-sm text-muted-foreground">近 {TIMELINE_WINDOW_LABELS[window]}无告警</p>
        ) : (
          <div className="flex">
            <div className="flex w-24 shrink-0 flex-col pt-5 @2xl/main:w-38">
              {timeline.lanes.map((lane) => (
                <div key={lane.deviceId ?? 'site'} className="flex min-w-0 items-center gap-1.5 pr-3" style={{ height: laneHeight(lane.rows) }}>
                  <span className="truncate text-xs font-medium" title={deviceName(lane.deviceId)}>{deviceName(lane.deviceId)}</span>
                  {lane.segments.length > MAX_LANE_ROWS && lane.rows === MAX_LANE_ROWS ? (
                    <span className="shrink-0 font-mono text-micro text-subtle-foreground" title={`${lane.segments.length} 条告警，时间重叠的显示在同一行`}>{lane.segments.length}</span>
                  ) : null}
                  {lane.waiting > 0 ? (
                    <span className="shrink-0 rounded-full bg-destructive-soft px-1.5 font-mono text-micro text-destructive-text" title={`${lane.waiting} 条未确认`}>{lane.waiting}</span>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="relative min-w-0 flex-1">
              <div className="relative h-5" aria-hidden="true">
                {ticks.filter((tick) => tick.at <= 0.87).map((tick, index) => (
                  <span
                    key={tick.at}
                    // Narrow tracks keep only every other label so they never run together.
                    className={cn('absolute top-0 font-mono text-micro text-subtle-foreground', index === 0 && tick.at < 0.04 ? '' : '-translate-x-1/2', index > 0 && 'hidden @xl/main:block', index % 2 === 1 && '@xl/main:hidden @3xl/main:block')}
                    style={{ left: `${tick.at * 100}%` }}
                  >
                    {tick.label}
                  </span>
                ))}
                <span className="absolute top-0 right-0 font-mono text-micro font-semibold text-primary">现在</span>
              </div>
              <div className="relative">
                {ticks.map((tick) => (
                  <span key={tick.at} aria-hidden="true" className="absolute inset-y-0 w-px bg-chart-grid" style={{ left: `${tick.at * 100}%` }} />
                ))}
                {timeline.bursts.map((burst) => (
                  <span
                    key={burst.key}
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-y-0.5 -ml-1 rounded-md border border-dashed border-primary bg-primary-soft/40"
                    style={{ left: `${burst.start * 100}%`, width: `calc(${(burst.end - burst.start) * 100}% + 14px)` }}
                  />
                ))}
                {timeline.lanes.map((lane) => (
                  <div key={lane.deviceId ?? 'site'} role="group" aria-label={deviceName(lane.deviceId)} className="relative border-b border-dashed border-divider last:border-b-0" style={{ height: laneHeight(lane.rows) }}>
                    {lane.segments.map((segment) => (
                      <Segment key={segment.alarm.alarmId} segment={segment} selected={segment.alarm.alarmId === selectedId} timeZone={timeZone} onSelect={onSelect} />
                    ))}
                  </div>
                ))}
                <span aria-hidden="true" className="absolute inset-y-0 right-0 w-0.5 bg-primary" />
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Legend />
          {timeline.hiddenLanes > 0 ? <span className="text-xs text-muted-foreground">另有 {timeline.hiddenLanes} 台设备，可在下方列表中查看</span> : null}
          {timeline.bursts.length > 0 ? (
            <span className="text-xs text-primary">
              虚线框：多台设备 10 分钟内相继报警{timeline.bursts.length === 1 ? `（${timeline.bursts[0]!.count} 条）` : `，共 ${timeline.bursts.length} 处`}
            </span>
          ) : null}
        </div>
      </div>
    </Panel>
  );
});
