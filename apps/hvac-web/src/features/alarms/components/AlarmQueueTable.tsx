import { useState } from 'react';
import { CircleCheck, Search, X } from 'lucide-react';
import { Panel } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import {
  Faceted,
  FacetedBadgeList,
  FacetedContent,
  FacetedEmpty,
  FacetedGroup,
  FacetedItem,
  FacetedList,
  FacetedTrigger,
} from '@/components/ui/faceted';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatRelative, formatTime, personLabel } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import type { Alarm, AlarmSeverity } from '../alarm-api';
import { edgeSourceLabel } from '../alarm-operations';
import { formatDuration, SEVERITY_LABELS, SEVERITY_LEVEL, SEVERITY_ORDER, SeverityBadge } from '../alarm-presentation';

const PAGE_SIZE = 25;

export type AlarmView = 'active' | 'unack' | 'suppressed' | 'cleared' | 'all';

export const ALARM_VIEWS: readonly { readonly value: AlarmView; readonly label: string }[] = [
  { value: 'active', label: '活动' },
  { value: 'unack', label: '未确认' },
  { value: 'suppressed', label: '已抑制' },
  { value: 'cleared', label: '已恢复' },
  { value: 'all', label: '全部' },
];

function statusText(alarm: Alarm): string {
  if (alarm.condition === 'CLEARED') return '已恢复';
  if (alarm.suppression) return '已抑制';
  return alarm.acknowledgement ? '已确认' : '未确认';
}

/** State and who has it, in one cell: "未确认", "已确认 · 本人". */
function statusCell(alarm: Alarm, myId: string): string {
  const state = statusText(alarm);
  return alarm.assigneeId && alarm.condition === 'ACTIVE' ? `${state} · ${personLabel(alarm.assigneeId, myId)}` : state;
}

export interface AlarmQueueState {
  readonly isPending: boolean;
  readonly error: Error | null;
  readonly readingMore: boolean;
  readonly reachedAutoPageCap: boolean;
  readonly loadedPages: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isFetchNextPageError: boolean;
  readonly fetchNextPage: () => void;
}

/** Every alarm in the chosen view as a sortable work list: the page's detail layer under the timeline. */
export function AlarmQueueTable({
  alarms,
  view,
  counts,
  onViewChange,
  query,
  onQueryChange,
  severities,
  onSeveritiesChange,
  deviceFilter,
  onClearDevice,
  onClearFilters,
  filtered,
  state,
  cursorId,
  openId,
  onOpen,
  deviceName,
  myId,
  now,
  timeZone,
  emptyCaption,
}: {
  readonly alarms: readonly Alarm[];
  readonly view: AlarmView;
  readonly counts: Partial<Record<AlarmView, number>>;
  readonly onViewChange: (view: AlarmView) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly severities: readonly AlarmSeverity[];
  readonly onSeveritiesChange: (severities: AlarmSeverity[]) => void;
  readonly deviceFilter: string | null;
  readonly onClearDevice: () => void;
  readonly onClearFilters: () => void;
  readonly filtered: boolean;
  readonly state: AlarmQueueState;
  readonly cursorId: string | undefined;
  readonly openId: string | undefined;
  readonly onOpen: (alarmId: string) => void;
  readonly deviceName: (deviceId: string | null) => string;
  readonly myId: string;
  readonly now: number;
  readonly timeZone: string;
  readonly emptyCaption: string;
}) {
  // The list shows a page of rows and grows on request, so a storm of alarms never makes the page endless.
  const [shown, setShown] = useState(PAGE_SIZE);
  const [shownFor, setShownFor] = useState(view);
  if (shownFor !== view) {
    setShownFor(view);
    setShown(PAGE_SIZE);
  }
  return (
    <Panel role="region" aria-label="告警列表">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-divider px-4 py-2">
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={(value) => { if (isOneOf(ALARM_VIEWS.map((option) => option.value), value)) onViewChange(value); }}
          aria-label="告警范围"
          variant="outline"
          size="sm"
          className="flex-wrap"
        >
          {ALARM_VIEWS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value} className="gap-1.5 px-2.5">
              {option.label}
              {counts[option.value] !== undefined ? <span className="font-mono text-micro text-subtle-foreground">{counts[option.value]}</span> : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div role="toolbar" aria-label="筛选告警" className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {deviceFilter ? (
            <Button variant="outline" size="sm" aria-label={`清除设备筛选：${deviceFilter}`} onClick={onClearDevice}>
              设备：{deviceFilter}
              <X data-icon="inline-end" />
            </Button>
          ) : null}
          {filtered ? <Button variant="ghost" size="sm" onClick={onClearFilters}>清除筛选</Button> : null}
          <Faceted
            multiple
            value={[...severities]}
            onValueChange={(value) => onSeveritiesChange((value ?? []).filter((item): item is AlarmSeverity => isOneOf(SEVERITY_ORDER, item)))}
          >
            <FacetedTrigger asChild>
              <Button variant="outline" size="sm" className="border-dashed font-normal">
                <FacetedBadgeList options={SEVERITY_ORDER.map((severity) => ({ label: SEVERITY_LABELS[severity], value: severity }))} placeholder="严重度" />
              </Button>
            </FacetedTrigger>
            <FacetedContent className="w-44">
              <FacetedList>
                <FacetedEmpty>没有选项</FacetedEmpty>
                <FacetedGroup>
                  {SEVERITY_ORDER.map((severity) => (
                    <FacetedItem key={severity} value={severity}>
                      <SeverityMark level={SEVERITY_LEVEL[severity]} label="" />
                      <span>{SEVERITY_LABELS[severity]}</span>
                    </FacetedItem>
                  ))}
                </FacetedGroup>
              </FacetedList>
            </FacetedContent>
          </Faceted>
          <InputGroup className="h-8 w-56 min-w-0">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput aria-label="搜索告警" placeholder="告警、说明或设备" value={query} onChange={(event) => onQueryChange(event.target.value)} />
          </InputGroup>
        </div>
      </div>

      {state.error ? (
        <p className="px-4 py-6 text-sm text-destructive-text">告警暂时无法读取：{state.error.message}</p>
      ) : state.isPending || (state.readingMore && alarms.length === 0) ? (
        <div className="flex flex-col gap-2 p-4"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div>
      ) : alarms.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><CircleCheck className="size-4" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">{filtered ? '没有符合条件的告警' : view === 'active' ? '当前没有活动告警' : '没有告警'}</p>
          <p className="text-xs text-muted-foreground">{filtered ? '调整筛选条件后再次查看' : emptyCaption}</p>
        </div>
      ) : (
        <Table aria-label="告警记录">
          <TableHeader>
            <TableRow>
              <TableHead className="hidden w-24 pl-4 @2xl/main:table-cell">严重度</TableHead>
              <TableHead className="pl-4 @2xl/main:pl-2">告警</TableHead>
              <TableHead className="hidden w-32 @2xl/main:table-cell">设备</TableHead>
              <TableHead className="hidden w-28 @2xl/main:table-cell">状态</TableHead>
              <TableHead className="w-24 pr-4 text-right">持续</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {alarms.slice(0, shown).map((alarm) => {
              const quiet = alarm.condition === 'CLEARED';
              return (
                <TableRow
                  key={alarm.alarmId}
                  id={`alarm-${alarm.alarmId}`}
                  aria-current={alarm.alarmId === cursorId ? 'true' : undefined}
                  data-state={alarm.alarmId === openId ? 'selected' : undefined}
                  onClick={() => onOpen(alarm.alarmId)}
                  className={cn('cursor-pointer active:bg-muted', alarm.alarmId === cursorId && 'bg-accent')}
                >
                  <TableCell className="hidden pl-4 @2xl/main:table-cell"><SeverityBadge severity={alarm.currentSeverity} /></TableCell>
                  <TableCell className="max-w-0 pl-4 @2xl/main:pl-2">
                    <span className="float-left mt-1.5 mr-2 @2xl/main:hidden"><SeverityMark level={SEVERITY_LEVEL[alarm.currentSeverity]} label={SEVERITY_LABELS[alarm.currentSeverity]} /></span>
                    <button
                      type="button"
                      onClick={(event) => { event.stopPropagation(); onOpen(alarm.alarmId); }}
                      className={cn('block max-w-full truncate rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring-soft', quiet ? 'font-medium text-secondary-foreground' : 'font-semibold')}
                      title={alarm.title}
                    >
                      {alarm.title}
                    </button>
                    <span className="block truncate text-xs text-muted-foreground @2xl/main:hidden">{deviceName(alarm.deviceId ?? null)} · {statusCell(alarm, myId)}</span>
                    {alarm.occurrenceCount > 1 || alarm.edgeProjection ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {alarm.occurrenceCount > 1 ? `发生 ${alarm.occurrenceCount} 次` : ''}
                        {alarm.occurrenceCount > 1 && alarm.edgeProjection ? ' · ' : ''}
                        {alarm.edgeProjection ? edgeSourceLabel(alarm.edgeProjection) : ''}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden max-w-0 truncate @2xl/main:table-cell">{deviceName(alarm.deviceId ?? null)}</TableCell>
                  <TableCell className={cn('hidden max-w-0 truncate @2xl/main:table-cell', statusText(alarm) === '未确认' ? 'font-medium' : 'text-muted-foreground')}>{statusCell(alarm, myId)}</TableCell>
                  <TableCell className="pr-4 text-right whitespace-nowrap tabular-nums" title={`${formatTime(alarm.firstOccurredAt, timeZone)} 开始 · ${formatRelative(alarm.firstOccurredAt, now)}`}>
                    {formatDuration(alarm.firstOccurredAt, alarm.clearedAt ?? undefined, now)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      {alarms.length > shown ? (
        <div className="flex justify-center p-3">
          <Button variant="outline" size="sm" onClick={() => setShown((count) => count + PAGE_SIZE)}>
            再显示 {Math.min(PAGE_SIZE, alarms.length - shown)} 条 · 共 {alarms.length} 条
          </Button>
        </div>
      ) : null}
      {state.readingMore && alarms.length > 0 ? <p className="px-4 py-3 text-xs text-muted-foreground">正在读取全部记录以完成筛选…</p> : null}
      {state.isFetchNextPageError ? (
        <div className="flex flex-col items-center gap-2 p-3">
          <p className="text-center text-xs text-destructive-text">加载更早告警失败</p>
          <Button variant="outline" size="sm" disabled={state.isFetchingNextPage} onClick={state.fetchNextPage}>
            {state.isFetchingNextPage ? '正在重试…' : '重试加载'}
          </Button>
        </div>
      ) : null}
      {state.hasNextPage && !state.readingMore && !state.isFetchNextPageError ? (
        <div className="flex flex-col items-center gap-2 p-3">
          {state.reachedAutoPageCap ? <p className="text-center text-xs text-muted-foreground">已检索前 {state.loadedPages} 页，还有更早记录</p> : null}
          <Button variant="outline" size="sm" disabled={state.isFetchingNextPage} onClick={state.fetchNextPage}>
            {state.isFetchingNextPage ? '正在读取…' : '加载更早的告警'}
          </Button>
        </div>
      ) : null}

      <div className="mt-auto hidden items-center gap-1.5 border-t border-divider px-4 py-2 text-micro text-subtle-foreground @xl/main:flex">
        <Kbd>J</Kbd><Kbd>K</Kbd> 上下切换
        <Kbd className="ml-2">Enter</Kbd> 打开详情
        <Kbd className="ml-2">A</Kbd> 确认
        <Kbd className="ml-2">C</Kbd> 创建工单
      </div>
    </Panel>
  );
}
