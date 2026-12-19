import { CalendarOff, Check, ChevronLeft, ChevronRight, Undo2, X } from 'lucide-react';
import type {
  OperatingException,
  OperatingExceptionDecision,
  OperatingExceptionStatus,
} from '@/api/generated/platformGateway.gen';
import { DataTableBlock } from '@/blocks/data-table';
import { Panel } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { scheduleErrorMessage } from '../query';
import { EXCEPTION_KIND_LABELS, EXCEPTION_STATUS_LABELS, formatMinuteOfDay } from '../schedule-model';
import { exceptionDecisionRights } from './ExceptionDecisionDialog';

const STATUS_FILTERS: readonly { readonly value: 'ALL' | OperatingExceptionStatus; readonly label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'PENDING_APPROVAL', label: '待审批' },
  { value: 'APPROVED', label: '已生效' },
  { value: 'REJECTED', label: '已驳回' },
  { value: 'CANCELLED', label: '已撤回' },
];

const STATUS_BADGE: Readonly<
  Record<OperatingExceptionStatus, { readonly marker: string; readonly className: string }>
> = {
  PENDING_APPROVAL: {
    marker: '▲',
    className: 'bg-warning-soft text-warning-text border-warning/30',
  },
  APPROVED: {
    marker: '●',
    className: 'bg-success-soft text-success-text border-success/30',
  },
  REJECTED: {
    marker: '◆',
    className: 'bg-destructive-soft text-destructive-text border-destructive/30',
  },
  CANCELLED: {
    marker: '○',
    className: 'bg-muted text-muted-foreground border-border',
  },
};

export interface ScheduleExceptionsTabProps {
  readonly timezone: string;
  readonly currentPrincipalId: string;
  readonly items: readonly OperatingException[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly statusFilter: OperatingExceptionStatus | undefined;
  readonly page: number;
  readonly pageSize: number;
  readonly canManageSchedule: boolean;
  readonly onRetry: () => void;
  readonly onStatusFilterChange: (next: OperatingExceptionStatus | undefined) => void;
  readonly onPageChange: (nextPage: number) => void;
  readonly onDecide: (item: OperatingException, decision: OperatingExceptionDecision) => void;
}

export function ScheduleExceptionsTab({
  timezone,
  currentPrincipalId,
  items,
  isLoading,
  isError,
  error,
  statusFilter,
  page,
  pageSize,
  canManageSchedule,
  onRetry,
  onStatusFilterChange,
  onPageChange,
  onDecide,
}: ScheduleExceptionsTabProps) {
  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pagedItems = items.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <DataTableBlock
      id="schedule-exceptions"
      title="运行例外记录"
      description="按日期整天覆盖每周规则，已生效的日期不能重叠"
      actions={
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          spacing={1}
          value={statusFilter ?? 'ALL'}
          onValueChange={(value) => {
            const matched = STATUS_FILTERS.find((item) => item.value === value);
            if (!matched) return;
            onStatusFilterChange(matched.value === 'ALL' ? undefined : matched.value);
          }}
          aria-label="运行例外状态筛选"
        >
          {STATUS_FILTERS.map((filter) => (
            <ToggleGroupItem
              key={filter.value}
              value={filter.value}
              className="text-xs data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary"
            >
              {filter.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
    >
      {isError ? (
        <StateCard
          tone="danger"
          title={<h3 className="text-base font-semibold">无法读取运行例外记录</h3>}
          description={scheduleErrorMessage(error, '请检查网络连接或稍后重试', 'exception')}
        >
          <Button variant="outline" size="sm" onClick={onRetry}>
            重试
          </Button>
        </StateCard>
      ) : (
        <Panel className="overflow-hidden">
          {isLoading ? (
            <div className="px-6 py-10 text-center text-sm text-muted-foreground">
              正在加载运行例外…
            </div>
          ) : totalCount === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
              <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <CalendarOff className="size-5" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-foreground">
                {statusFilter
                  ? `筛选条件下没有「${EXCEPTION_STATUS_LABELS[statusFilter]}」状态的运行例外`
                  : '尚未登记任何运行例外'}
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                {statusFilter
                  ? '可切换上方状态筛选查看其他记录。'
                  : '遇到法定节假日停机、冷站设备维保停机或租户临时加班供冷时，可申请运行例外以覆盖对应日期的每周规则。'}
              </p>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">例外名称与原因</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>覆盖日期（全天）</TableHead>
                    <TableHead>当日供冷安排</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>申请与审批记录</TableHead>
                    <TableHead className="pr-5 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedItems.map((item) => {
                    const { canApproveOrReject, canCancel } = exceptionDecisionRights(item, {
                      canManageSchedule,
                      currentPrincipalId,
                    });
                    const badge = STATUS_BADGE[item.status];

                    return (
                      <TableRow key={item.id}>
                        <TableCell className="max-w-64 pl-5 align-top">
                          <div className="font-medium text-foreground">{item.title}</div>
                          <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                            {item.reason}
                          </div>
                        </TableCell>

                        <TableCell className="align-top whitespace-nowrap">
                          <span className="rounded-sm border border-border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground">
                            {EXCEPTION_KIND_LABELS[item.kind]}
                          </span>
                        </TableCell>

                        <TableCell className="align-top whitespace-nowrap tabular-nums">
                          {item.startDate === item.endDate
                            ? item.startDate
                            : `${item.startDate} 至 ${item.endDate}`}
                        </TableCell>

                        <TableCell className="align-top text-xs tabular-nums">
                          {item.kind !== 'OVERTIME_COOLING' ||
                          item.replacementSlots.length === 0 ? (
                            <span className="text-muted-foreground">全天停机</span>
                          ) : (
                            <div className="space-y-0.5">
                              {item.replacementSlots.map((slot, idx) => (
                                <div key={idx}>
                                  {formatMinuteOfDay(slot.startMinute)}–
                                  {formatMinuteOfDay(slot.endMinute)}
                                  {slot.targetSupplyTempC !== undefined
                                    ? `（参考 ${slot.targetSupplyTempC.toFixed(1)} °C）`
                                    : ''}
                                </div>
                              ))}
                            </div>
                          )}
                        </TableCell>

                        <TableCell className="align-top whitespace-nowrap">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium',
                              badge.className,
                            )}
                          >
                            <span aria-hidden="true">{badge.marker}</span>
                            {EXCEPTION_STATUS_LABELS[item.status]}
                          </span>
                        </TableCell>

                        <TableCell className="max-w-60 align-top text-xs text-muted-foreground">
                          <div>
                            申请：{item.requestedByDisplay} · {formatTime(item.createdAt, timezone)}
                          </div>
                          {item.decidedByDisplay ? (
                            <div className="mt-0.5">
                              处理：{item.decidedByDisplay}
                              {item.decidedAt ? ` · ${formatTime(item.decidedAt, timezone)}` : ''}
                            </div>
                          ) : null}
                          {item.decisionNote ? (
                            <div className="mt-0.5 text-foreground/80">
                              备注：{item.decisionNote}
                            </div>
                          ) : null}
                        </TableCell>

                        <TableCell className="pr-5 text-right align-top whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canApproveOrReject ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="default"
                                  onClick={() => onDecide(item, 'APPROVE')}
                                >
                                  <Check data-icon="inline-start" />
                                  审批通过
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onDecide(item, 'REJECT')}
                                >
                                  <X data-icon="inline-start" />
                                  驳回
                                </Button>
                              </>
                            ) : null}
                            {canCancel ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => onDecide(item, 'CANCEL')}
                              >
                                <Undo2 data-icon="inline-start" />
                                撤回
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>

              <div className="flex items-center justify-between border-t border-divider px-5 py-2.5 text-xs text-muted-foreground tabular-nums">
                <span>共 {totalCount} 条</span>
                <div className="inline-flex items-center gap-2">
                  <span>
                    第 {safePage} / {totalPages} 页
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="上一页"
                    disabled={safePage <= 1}
                    onClick={() => onPageChange(safePage - 1)}
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label="下一页"
                    disabled={safePage >= totalPages}
                    onClick={() => onPageChange(safePage + 1)}
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </Panel>
      )}
    </DataTableBlock>
  );
}
