import { CircleCheck } from 'lucide-react';
import { Panel, PanelCount, PanelHeader } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { formatRelative } from '@/lib/operator-format';
import type { Alarm } from '../alarm-api';
import { formatSpan, SEVERITY_LABELS, SEVERITY_LEVEL } from '../alarm-presentation';

const SHOWN = 4;

export interface AlarmHistorySummary {
  readonly days: number;
  readonly raised: number;
  readonly meanTimeToClear: number | null;
  readonly topDevice: { readonly name: string; readonly count: number; readonly onFilter: () => void } | null;
}

/**
 * The right column: the active alarms nobody has acknowledged, worst first, each with its first step (确认、建工单)
 * beside it, and a one-line look back over the last two weeks under them.
 */
export function AlarmNowPanel({ waiting, isPending, isError, onRetry, deviceName, now, onOpen, onAcknowledge, acknowledging, onCreateWorkOrder, canCreateWorkOrder, onShowAll, history }: {
  readonly waiting: readonly Alarm[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly deviceName: (deviceId: string | null) => string;
  readonly now: number;
  readonly onOpen: (alarmId: string) => void;
  readonly onAcknowledge: (alarm: Alarm) => void;
  readonly acknowledging: string | null;
  readonly onCreateWorkOrder: (alarmId: string) => void;
  readonly canCreateWorkOrder: boolean;
  readonly onShowAll: () => void;
  readonly history: AlarmHistorySummary | null;
}) {
  const shown = waiting.slice(0, SHOWN);
  return (
    <Panel role="region" aria-label="现在要处理">
      <PanelHeader title="现在要处理" badge={waiting.length > 0 ? <PanelCount count={waiting.length} tone="urgent" /> : null} />
      {isPending ? (
        <div className="flex flex-col gap-3 p-4"><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
      ) : isError ? (
        <div className="flex flex-col items-start gap-2 p-4">
          <p className="text-sm text-destructive-text">活动告警暂时无法读取</p>
          <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><CircleCheck className="size-4" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">没有待确认的告警</p>
          <p className="text-xs text-muted-foreground">活动告警均已有人跟进</p>
        </div>
      ) : (
        <ul className="flex flex-col">
          {shown.map((alarm) => (
            <li key={alarm.alarmId} className="flex flex-col gap-1.5 border-b border-divider px-4 py-3">
              <button
                type="button"
                onClick={() => onOpen(alarm.alarmId)}
                className="flex min-w-0 items-start gap-2 rounded-sm text-left outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
              >
                <SeverityMark level={SEVERITY_LEVEL[alarm.currentSeverity]} label={SEVERITY_LABELS[alarm.currentSeverity]} className="mt-1.5" />
                <span className="line-clamp-2 text-sm font-semibold" title={alarm.title}>{alarm.title}</span>
              </button>
              <p className="truncate pl-4.5 text-xs text-muted-foreground">
                {deviceName(alarm.deviceId ?? null)} · {formatRelative(alarm.firstOccurredAt, now)}开始
              </p>
              {alarm.summary ? <p className="line-clamp-2 pl-4.5 text-xs text-secondary-foreground">{alarm.summary}</p> : null}
              <div className="flex gap-2 pt-1 pl-4.5">
                <Button size="sm" aria-label={`确认：${alarm.title}`} disabled={acknowledging === alarm.alarmId} onClick={() => onAcknowledge(alarm)}>
                  {acknowledging === alarm.alarmId ? '确认中…' : '确认'}
                </Button>
                {canCreateWorkOrder ? <Button size="sm" variant="outline" aria-label={`建工单：${alarm.title}`} onClick={() => onCreateWorkOrder(alarm.alarmId)}>建工单</Button> : null}
                <Button size="sm" variant="ghost" aria-label={`详情：${alarm.title}`} className="ml-auto text-muted-foreground" onClick={() => onOpen(alarm.alarmId)}>详情</Button>
              </div>
            </li>
          ))}
          {waiting.length > SHOWN ? (
            <li className="px-4 py-2.5">
              <button type="button" onClick={onShowAll} className="text-xs font-medium text-primary hover:underline">另有 {waiting.length - SHOWN} 条 · 在列表中查看全部 ›</button>
            </li>
          ) : null}
        </ul>
      )}
      {history ? (
        <div className="mt-auto flex flex-col gap-1 border-t border-divider px-4 py-3 text-xs text-muted-foreground">
          <span>
            近 {history.days} 天 <span className="font-medium text-foreground tabular-nums">{history.raised}</span> 条
            {history.meanTimeToClear !== null ? <> · 平均 <span className="font-medium text-foreground">{formatSpan(history.meanTimeToClear)}</span> 恢复</> : null}
          </span>
          {history.topDevice ? (
            <span className="min-w-0 truncate">
              告警最多：
              <button type="button" onClick={history.topDevice.onFilter} className="font-medium text-primary hover:underline">{history.topDevice.name}</button>
              {' '}{history.topDevice.count} 条
            </span>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
