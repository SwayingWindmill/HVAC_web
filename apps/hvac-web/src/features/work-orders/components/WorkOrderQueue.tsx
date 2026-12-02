import { AlertCircle, ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react';
import type { WorkOrder } from '@/api/work-orders';
import { Panel } from '@/blocks/panel';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatCompactTime } from '@/lib/operator-format';
import { isOneOf } from '@/lib/typed';
import { cn } from '@/lib/utils';
import { PRIORITY_LABELS, STATUS_LABELS } from '../work-order-presentation';
import { DUE_BUCKET_LABELS, dueLabel, groupByDue, isDone, isOverdue, pageOf, PRIORITY_LEVEL, WORK_CENTER_VIEWS, type WorkCenterView } from '../work-order-queue';
import { StatusShape } from './StatusShape';

const VIEW_LABELS: Readonly<Record<WorkCenterView, string>> = {
  open: '未完成',
  mine: '本人负责的',
  overdue: '已超期',
  unassigned: '未指派',
  blocked: '受阻',
  done: '已结束',
  all: '全部',
};
const EMPTY_LABELS: Readonly<Record<WorkCenterView, string>> = {
  open: '暂无未完成的工单',
  mine: '当前账号暂无负责的未完成工单',
  overdue: '暂无超期的工单',
  unassigned: '未完成的工单都有人负责',
  blocked: '暂无受阻的工单',
  done: '暂无已结束的工单',
  all: '暂无工单',
};
export const PAGE_SIZE = 25;
// Only urgent and high orders carry a warm mark; medium and low stay quiet and say their priority in words.
const PRESSING: ReadonlySet<WorkOrder['priority']> = new Set(['URGENT', 'HIGH']);

export interface QueueRow {
  readonly order: WorkOrder;
  readonly source: string;
  readonly owner: string;
}

function Checklist({ order }: { readonly order: WorkOrder }) {
  const { total, completed } = order.tasks;
  if (total === 0) return null;
  return (
    <span className="flex w-16 items-center gap-1.5" aria-label={`检查项完成 ${completed} / ${total}`}>
      <span className="h-1 flex-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${(completed / total) * 100}%` }} />
      </span>
      <span className="font-mono text-micro text-muted-foreground tabular-nums">{completed}/{total}</span>
    </span>
  );
}

function QueueRowButton({ row, selected, now, timeZone, onOpen }: {
  readonly row: QueueRow;
  readonly selected: boolean;
  readonly now: number;
  readonly timeZone: string;
  readonly onOpen: () => void;
}) {
  const { order } = row;
  const overdue = isOverdue(order, now);
  const done = isDone(order);
  // A finished order says when it closed; an open one when it is due.
  const when = done ? `结束 ${formatCompactTime(order.updatedAt, timeZone, now)}` : dueLabel(order, now, timeZone);
  return (
    <button
      type="button"
      data-work-order={order.workOrderId}
      onClick={onOpen}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'relative grid w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-left outline-none transition-colors duration-100 hover:bg-accent focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft focus-visible:ring-inset active:bg-muted',
        selected && 'bg-primary-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary hover:bg-primary-soft',
      )}
    >
      {!done && PRESSING.has(order.priority) ? <SeverityMark level={PRIORITY_LEVEL[order.priority]} label={`${PRIORITY_LABELS[order.priority]}优先`} /> : <span aria-hidden="true" />}
      <span className={cn('truncate text-sm font-medium', done ? 'text-muted-foreground' : 'text-foreground')}>{order.title}</span>
      <span className={cn('text-xs whitespace-nowrap tabular-nums', overdue ? 'font-semibold text-warning-text' : 'text-muted-foreground')}>{when ?? ''}</span>
      <span className="col-start-2 flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
        <StatusShape status={order.status} />
        <span className="text-foreground">{STATUS_LABELS[order.status]}</span>
        <span aria-hidden="true">·</span>
        <span>{row.owner}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{PRIORITY_LABELS[order.priority]}优先 · {row.source}</span>
      </span>
      <span className="flex justify-end"><Checklist order={order} /></span>
    </button>
  );
}

/**
 * The work-order page's anchor (DESIGN.md §5.3, 工作队列): view chips that carry the counts, then the orders in the
 * view grouped by when they are due, overdue on top. A row opens the order in the detail column beside the list.
 */
export function WorkOrderQueue({ view, counts, rows, state, page, selectedId, now, timeZone, onViewChange, onPageChange, onOpen, onRetry }: {
  readonly view: WorkCenterView;
  readonly counts: Partial<Record<WorkCenterView, number>>;
  readonly rows: readonly QueueRow[];
  readonly state: 'pending' | 'error' | 'ready';
  readonly page: number;
  readonly selectedId: string | undefined;
  readonly now: number;
  readonly timeZone: string;
  readonly onViewChange: (view: WorkCenterView) => void;
  readonly onPageChange: (page: number) => void;
  readonly onOpen: (workOrderId: string) => void;
  readonly onRetry: () => void;
}) {
  const shown = pageOf(rows, page, PAGE_SIZE);
  const groups = groupByDue(shown.items.map((row) => row.order), now, timeZone);
  const rowById = new Map(shown.items.map((row) => [row.order.workOrderId, row]));
  return (
    <Panel role="region" aria-label="工单列表">
      <div className="border-b border-divider px-3 py-2.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={1}
          value={view}
          onValueChange={(value) => { if (isOneOf(WORK_CENTER_VIEWS, value)) onViewChange(value); }}
          aria-label="工单范围"
          className="flex-wrap"
        >
          {WORK_CENTER_VIEWS.map((key) => (
            <ToggleGroupItem key={key} value={key} className="gap-1.5 rounded-full px-3 data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary">
              {key === 'overdue' && (counts.overdue ?? 0) > 0 ? <SeverityMark level="minor" label="" /> : null}
              {VIEW_LABELS[key]}
              {counts[key] !== undefined ? <span className="font-mono text-micro text-muted-foreground tabular-nums">{counts[key]}</span> : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {state === 'pending' ? (
        <div className="flex flex-col gap-2 p-4" aria-label="正在读取工单"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      ) : state === 'error' ? (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-destructive-soft text-destructive-text"><AlertCircle className="size-4.5" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">工单暂时无法读取</p>
          <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
          <span className="flex size-9 items-center justify-center rounded-xl bg-success-soft text-success-text"><CircleCheck className="size-4.5" aria-hidden="true" /></span>
          <p className="text-sm font-semibold">{EMPTY_LABELS[view]}</p>
        </div>
      ) : (
        <div
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const ids = shown.items.map((row) => row.order.workOrderId);
            const at = selectedId ? ids.indexOf(selectedId) : -1;
            const next = ids[Math.min(ids.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))];
            if (!next) return;
            event.preventDefault();
            onOpen(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-work-order="${next}"]`)?.focus();
          }}
        >
          {groups.map((group, index) => (
            <section key={`${group.key}-${index}`} aria-label={group.key === 'done' ? '已结束' : DUE_BUCKET_LABELS[group.key]}>
              {group.key === 'done' ? null : (
                <h3 className={cn('flex h-8 items-center gap-2 border-b border-divider bg-muted px-4 text-xs font-semibold', group.key === 'overdue' ? 'text-warning-text' : 'text-muted-foreground')}>
                  {DUE_BUCKET_LABELS[group.key]}
                  <span className="font-mono font-medium text-subtle-foreground">{group.items.length}</span>
                </h3>
              )}
              <ul>
                {group.items.map((order) => (
                  <li key={order.workOrderId} className="border-b border-divider last:border-b-0">
                    <QueueRowButton row={rowById.get(order.workOrderId)!} selected={order.workOrderId === selectedId} now={now} timeZone={timeZone} onOpen={() => onOpen(order.workOrderId)} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {state === 'ready' && rows.length > 0 ? (
        <footer className="mt-auto flex h-11 items-center gap-3 border-t border-divider px-4 text-xs text-muted-foreground">
          <span>共 <span className="font-mono tabular-nums">{rows.length}</span> 张</span>
          {shown.pages > 1 ? (
            <nav aria-label="翻页" className="ml-auto flex items-center gap-1">
              <span className="mr-1 font-mono tabular-nums">{shown.page} / {shown.pages}</span>
              <Button variant="ghost" size="icon-sm" aria-label="上一页" disabled={shown.page <= 1} onClick={() => onPageChange(shown.page - 1)}><ChevronLeft aria-hidden="true" /></Button>
              <Button variant="ghost" size="icon-sm" aria-label="下一页" disabled={shown.page >= shown.pages} onClick={() => onPageChange(shown.page + 1)}><ChevronRight aria-hidden="true" /></Button>
            </nav>
          ) : null}
        </footer>
      ) : null}
    </Panel>
  );
}
