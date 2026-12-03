import { memo, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { SeverityMark } from '@/components/severity-mark';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import type { TimeSlot } from '../timeline';
import { slotAtFraction } from '../trends-geometry';
import type { TrendsHoverStore } from '../trends-hover-store';
import {
  slotIndexAt,
  type GaugeReading,
  type Reading,
  type ReadingGroupId,
  type ReadingsModel,
} from '../trends-model';
import {
  GROUP_RULES,
  GROUP_TITLES,
  formatAt,
  formatValue,
  readingVerdict,
  type VerdictTone,
} from '../trends-presentation';
import { GapHatchDefs, GaugeSpark, StateStrip, useGaugeTicks } from './ReadingSpark';

const COLUMNS = 'grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_6.5rem_minmax(0,12rem)] items-center gap-x-4 px-4';
const FOCUS_HEIGHT = 160;
/** With fewer rows than this needing a look, 其余读数 starts open so a healthy plant still shows its curves. */
const STEADY_OPEN_BELOW = 8;
const SPARK_HEIGHT = 28;

export type ReadingsOrder = 'problems' | 'device';

export interface ReadingsCompare {
  readonly label: string;
  readonly on: boolean;
  readonly values: readonly (number | null)[] | null;
  readonly onToggle: (on: boolean) => void;
}

/** An alarm that began inside the window: a dashed line through every row at the moment it began. */
export interface AlarmBand {
  readonly id: string;
  readonly fromMs: number;
}

const NOOP_SUBSCRIBE = () => () => {};
function useHoverSlot(store: TrendsHoverStore, slots: readonly TimeSlot[]): number {
  const atMs = useSyncExternalStore(store.subscribe, store.getSnapshot, () => null);
  return atMs === null ? -1 : slotIndexAt(slots, atMs);
}

const VERDICT_TONE: Readonly<Record<VerdictTone, string>> = {
  warn: 'text-warning-text',
  fault: 'text-destructive-text',
  plain: 'text-foreground',
  muted: 'text-muted-foreground',
};

const ReadingValue = memo(function ReadingValue({
  reading,
  slots,
  hoverStore,
}: {
  readonly reading: Reading;
  readonly slots: readonly TimeSlot[];
  readonly hoverStore: TrendsHoverStore;
}) {
  const slot = useHoverSlot(hoverStore, slots);
  if (reading.kind === 'state') {
    const state = slot >= 0 ? reading.states[slot] : reading.latest;
    return (
      <span className={cn('text-right text-sm font-medium', state?.kind === 'FAULT' ? 'text-destructive-text' : 'text-foreground')}>
        {state?.label ?? '—'}
      </span>
    );
  }
  const value = slot >= 0 ? (reading.values[slot] ?? null) : reading.latest;
  const limits = reading.limits;
  const out =
    value !== null &&
    limits !== null &&
    slot >= 0 &&
    ((limits.max[slot] != null && value > limits.max[slot]!) || (limits.min[slot] != null && value < limits.min[slot]!));
  return (
    <span className={cn('text-right font-mono text-sm font-semibold tabular-nums', out ? 'text-warning-text' : 'text-foreground')}>
      {formatValue(value, reading.point.precision)}
      {value !== null && reading.point.unit ? <span className="ml-1 font-sans text-xs font-medium text-subtle-foreground">{reading.point.unit}</span> : null}
    </span>
  );
});

function CursorTime({ hoverStore, timezone, withDate }: { readonly hoverStore: TrendsHoverStore; readonly timezone: string; readonly withDate: boolean }) {
  const atMs = useSyncExternalStore(hoverStore.subscribe, hoverStore.getSnapshot, () => null);
  return <span className="text-right font-mono text-xs text-muted-foreground tabular-nums">{atMs === null ? '最新' : formatAt(atMs, timezone, withDate)}</span>;
}

function CursorLine({ hoverStore, fromMs, toMs }: { readonly hoverStore: TrendsHoverStore; readonly fromMs: number; readonly toMs: number }) {
  const atMs = useSyncExternalStore(hoverStore?.subscribe ?? NOOP_SUBSCRIBE, hoverStore.getSnapshot, () => null);
  if (atMs === null) return null;
  return <span className="absolute inset-y-0 w-px bg-foreground/35" style={{ left: `${((atMs - fromMs) / (toMs - fromMs)) * 100}%` }} />;
}

function FocusLegend({ reading, compare }: { readonly reading: GaugeReading; readonly compare: ReadingsCompare }) {
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 bg-chart-1" />读数平均值</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-xs bg-chart-fill" />最低到最高</span>
      {reading.limits ? (
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-xs bg-success-soft" />
          {reading.limits.basis === 'normal' ? '正常范围' : '设定值上下 1.5 °C'}
        </span>
      ) : null}
      {reading.setpoint ? (
        <span className="inline-flex items-center gap-1.5"><span className="w-3 border-t-2 border-dashed border-subtle-foreground" />{reading.setpoint.point.pointLabel}</span>
      ) : null}
      {reading.point.isSetpoint ? null : (
        <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 select-none">
          <Switch size="sm" aria-label={compare.label} checked={compare.on} onCheckedChange={compare.onToggle} />
          {compare.label}
        </label>
      )}
    </div>
  );
}

function FocusChart({ reading, compare }: { readonly reading: GaugeReading; readonly compare: ReadingsCompare }) {
  const ticks = useGaugeTicks(reading, FOCUS_HEIGHT);
  const gridValues = useMemo(() => ticks.map((tick) => tick.value), [ticks]);
  return (
    <div className="relative">
      <GaugeSpark reading={reading} height={FOCUS_HEIGHT} detailed compare={compare.on ? compare.values : null} gridValues={gridValues} />
      {ticks.map((tick) => (
        <span key={tick.value} aria-hidden="true" className="absolute left-1 -translate-y-full font-mono text-micro text-subtle-foreground tabular-nums" style={{ top: tick.top }}>
          {formatValue(tick.value, reading.point.precision)}
        </span>
      ))}
    </div>
  );
}

const ReadingRow = memo(function ReadingRow({
  reading,
  slots,
  fromMs,
  toMs,
  timezone,
  withDate,
  focused,
  compare,
  hoverStore,
  onToggleFocus,
}: {
  readonly reading: Reading;
  readonly slots: readonly TimeSlot[];
  readonly fromMs: number;
  readonly toMs: number;
  readonly timezone: string;
  readonly withDate: boolean;
  readonly focused: boolean;
  readonly compare: ReadingsCompare;
  readonly hoverStore: TrendsHoverStore;
  readonly onToggleFocus: (ref: string) => void;
}) {
  const verdict = readingVerdict(reading, slots.length, timezone, withDate);
  const { point } = reading;
  const name = (
    <>
      <span className="truncate text-sm font-semibold text-foreground">{point.pointLabel}</span>
      <span className="truncate text-xs text-muted-foreground">{point.deviceName}</span>
    </>
  );
  return (
    <li className={cn(COLUMNS, 'border-b border-divider py-2', focused && 'items-start bg-muted')}>
      <div className="min-w-0">
        {reading.kind === 'gauge' ? (
          <button
            type="button"
            aria-expanded={focused}
            onClick={() => onToggleFocus(point.ref)}
            className="-mx-1 flex w-full min-w-0 items-start gap-1 rounded-md px-1 py-0.5 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft"
          >
            {focused ? <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <span className="flex min-w-0 flex-col">{name}</span>
          </button>
        ) : (
          <div className="flex min-w-0 flex-col pl-5">{name}</div>
        )}
        {focused && reading.kind === 'gauge' ? <div className="pl-5"><FocusLegend reading={reading} compare={compare} /></div> : null}
      </div>
      <div className="min-w-0">
        {reading.kind === 'gauge' ? (
          focused ? <FocusChart reading={reading} compare={compare} /> : <GaugeSpark reading={reading} height={SPARK_HEIGHT} />
        ) : (
          <StateStrip reading={reading} fromMs={fromMs} toMs={toMs} />
        )}
      </div>
      <ReadingValue reading={reading} slots={slots} hoverStore={hoverStore} />
      <span className={cn('truncate text-right text-xs', VERDICT_TONE[verdict.tone])} title={verdict.text}>
        {verdict.tone === 'warn' ? <SeverityMark level="major" label="" className="mr-1 inline-flex align-[-1px]" /> : null}
        {verdict.tone === 'fault' ? <span className="mr-1 font-bold" aria-hidden="true">!</span> : null}
        {verdict.text}
      </span>
    </li>
  );
});

interface DisplayGroup {
  readonly key: string;
  readonly title: string;
  readonly rule: string | null;
  readonly tone: 'warn' | 'fault' | 'plain';
  readonly rows: readonly Reading[];
  readonly collapsible: boolean;
}

function displayGroups(model: ReadingsModel, order: ReadingsOrder, relatedTitle: string): readonly DisplayGroup[] {
  if (order === 'device') {
    const byDevice = new Map<string, Reading[]>();
    for (const row of model.groups.flatMap((group) => group.rows)) {
      const list = byDevice.get(row.point.deviceName) ?? [];
      list.push(row);
      byDevice.set(row.point.deviceName, list);
    }
    return [...byDevice.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
      .map(([device, rows]) => ({ key: device, title: device, rule: null, tone: 'plain', rows, collapsible: false }));
  }
  const tone: Readonly<Record<ReadingGroupId, DisplayGroup['tone']>> = {
    related: 'plain', outside: 'warn', state: 'fault', jump: 'plain', missing: 'plain', steady: 'plain',
  };
  return model.groups.map((group) => ({
    key: group.id,
    title: group.id === 'related' ? relatedTitle : GROUP_TITLES[group.id],
    rule: group.id === 'related' ? null : GROUP_RULES[group.id],
    tone: group.id === 'state' && !group.rows.some((row) => row.kind === 'state' && row.hasFault) ? 'plain' : tone[group.id],
    rows: group.rows,
    collapsible: group.id === 'steady' && model.groups.length > 1,
  }));
}

/**
 * Every reading of the site on one time axis, the ones that need a look first. One cursor runs through all
 * rows; a gauge row opens into a large chart with its normal band, setpoint and min–max envelope.
 */
export function ReadingsPanel({
  model,
  fromMs,
  toMs,
  timezone,
  relatedTitle,
  focusRef,
  order,
  compare,
  eventLane,
  alarmBands,
  hoverStore,
  onToggleFocus,
  onOrderChange,
}: {
  readonly model: ReadingsModel;
  readonly fromMs: number;
  readonly toMs: number;
  readonly timezone: string;
  readonly relatedTitle: string;
  readonly focusRef: string | null;
  readonly order: ReadingsOrder;
  readonly compare: ReadingsCompare;
  readonly eventLane: ReactNode;
  readonly alarmBands: readonly AlarmBand[];
  readonly hoverStore: TrendsHoverStore;
  readonly onToggleFocus: (ref: string) => void;
  readonly onOrderChange: (order: ReadingsOrder) => void;
}) {
  const axisRef = useRef<HTMLDivElement>(null);
  const [steadyChoice, setSteadyChoice] = useState<boolean | null>(null);
  const flagged = model.groups.reduce((sum, group) => sum + (group.id === 'steady' ? 0 : group.rows.length), 0);
  const steadyOpen = steadyChoice ?? flagged < STEADY_OPEN_BELOW;
  const withDate = toMs - fromMs > 86_400_000;
  const groups = useMemo(() => displayGroups(model, order, relatedTitle), [model, order, relatedTitle]);
  const span = toMs - fromMs;

  const ticks = useMemo(() => {
    const count = withDate ? 4 : 6;
    return Array.from({ length: count + 1 }, (_, i) => ({
      key: i,
      left: (i / count) * 100,
      label: formatAt(fromMs + (span * i) / count, timezone, withDate),
      edge: i === 0 ? 'start' : i === count ? 'end' : 'mid',
    }));
  }, [fromMs, span, timezone, withDate]);

  const handlePointer = (clientX: number) => {
    const rect = axisRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const index = slotAtFraction((clientX - rect.left) / rect.width, model.slots.length);
    hoverStore.setHoverAt(index < 0 ? null : model.slots[index]!.startMs);
  };

  return (
    <Panel aria-label="这段时间的读数" className="flex flex-col">
      <PanelHeader
        title="这段时间的读数"
        caption={`共 ${model.total} 个`}
        action={
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={order}
            onValueChange={(value) => {
              if (value === 'problems' || value === 'device') onOrderChange(value);
            }}
            aria-label="排列方式"
          >
            <ToggleGroupItem value="problems" className="px-3">需关注的在前</ToggleGroupItem>
            <ToggleGroupItem value="device" className="px-3">按设备</ToggleGroupItem>
          </ToggleGroup>
        }
      />
      <GapHatchDefs />
      <div className={cn(COLUMNS, 'border-b border-divider bg-muted py-1.5 text-xs font-medium text-muted-foreground')}>
        <span>读数</span>
        <div ref={axisRef} className="relative h-4 font-mono text-micro text-subtle-foreground tabular-nums" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              key={tick.key}
              className={tick.edge === 'start' ? 'absolute left-0' : tick.edge === 'end' ? 'absolute right-0' : 'absolute -translate-x-1/2'}
              style={tick.edge === 'mid' ? { left: `${tick.left}%` } : undefined}
            >
              {tick.label}
            </span>
          ))}
        </div>
        <CursorTime hoverStore={hoverStore} timezone={timezone} withDate={withDate} />
        <span className="text-right">这段时间</span>
      </div>

      <div
        className="relative"
        onPointerMove={(ev) => handlePointer(ev.clientX)}
        onPointerLeave={() => hoverStore.setHoverAt(null)}
      >
        <div className={cn(COLUMNS, 'pointer-events-none absolute inset-0 z-10')} aria-hidden="true">
          <div className="relative col-start-2 h-full">
            {alarmBands
              .filter((band) => band.fromMs > fromMs)
              .map((band) => (
                <span
                  key={band.id}
                  className="absolute inset-y-0 border-l border-dashed border-severity-major"
                  style={{ left: `${((band.fromMs - fromMs) / span) * 100}%` }}
                />
              ))}
            <CursorLine hoverStore={hoverStore} fromMs={fromMs} toMs={toMs} />
          </div>
        </div>

        <div className={cn(COLUMNS, 'border-b border-divider py-1.5')}>
          <span className="pl-5 text-xs font-medium text-muted-foreground">告警与控制指令</span>
          <div className="relative z-20 min-w-0">{eventLane}</div>
        </div>

        {groups.map((group) => {
          const hidden = group.collapsible && !steadyOpen;
          return (
            <section key={group.key} aria-label={group.title}>
              <h3 className={cn('flex items-center gap-1.5 px-4 pt-3 pb-1 text-xs font-semibold', group.tone === 'warn' ? 'text-warning-text' : group.tone === 'fault' ? 'text-destructive-text' : 'text-muted-foreground')}>
                {group.tone === 'warn' ? <SeverityMark level="major" label="" /> : null}
                {group.title}
                <span className="font-mono font-medium text-subtle-foreground tabular-nums">{group.rows.length}</span>
                {group.rule ? <InfoTip>{group.rule}</InfoTip> : null}
                {group.collapsible ? (
                  <button
                    type="button"
                    aria-expanded={steadyOpen}
                    onClick={() => setSteadyChoice(!steadyOpen)}
                    className="ml-1 font-medium text-primary hover:underline"
                  >
                    {steadyOpen ? '收起' : '展开'}
                  </button>
                ) : null}
              </h3>
              {hidden ? null : (
                <ul>
                  {group.rows.map((reading) => (
                    <ReadingRow
                      key={reading.point.ref}
                      reading={reading}
                      slots={model.slots}
                      fromMs={fromMs}
                      toMs={toMs}
                      timezone={timezone}
                      withDate={withDate}
                      focused={reading.point.ref === focusRef}
                      compare={compare}
                      hoverStore={hoverStore}
                      onToggleFocus={onToggleFocus}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
