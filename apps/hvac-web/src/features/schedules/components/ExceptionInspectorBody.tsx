import type { OperatingException, OperatingExceptionKind } from '@/api/generated/platformGateway.gen';
import { Button } from '@/components/ui/button';
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  EXCEPTION_KIND_LABELS,
  EXCEPTION_STATUS_LABELS,
  formatMinuteOfDay,
  type EffectiveScheduleDay,
  type EffectiveScheduleRange,
} from '../schedule-model';
import type { ExceptionDecisionRequest } from './ExceptionDecisionDialog';

// What an exception does, shown before anyone approves it: each covered date in view as "now" against "after",
// and the side effects the platform applies on those dates (DESIGN: the consequence sits beside the action).

const EFFECTS: Readonly<Record<OperatingExceptionKind, readonly string[]>> = {
  OVERTIME_COOLING: ['这几天按申请的时段供冷，期间运行不算计划外开机'],
  HOLIDAY_SHUTDOWN: ['这几天全天停机，期间运行会记为计划外开机', '这几天暂停自动优化'],
  MAINTENANCE_WINDOW: [
    '这几天全天停机，期间运行会记为计划外开机',
    '远程开机和设定值指令会被拦截，停机和故障复位仍可下发',
    '这几天暂停自动优化',
  ],
};

const MAX_PREVIEW_DAYS = 7;

function DayBar({ slots, tone }: { readonly slots: readonly { readonly startMinute: number; readonly endMinute: number }[]; readonly tone: 'now' | 'after' }) {
  return (
    <span className="relative block h-3 min-w-0 flex-1 rounded-sm bg-muted" aria-hidden="true">
      {slots.map((slot) => (
        <span
          key={`${slot.startMinute}-${slot.endMinute}`}
          style={{ left: `${(slot.startMinute / 1440) * 100}%`, width: `${((slot.endMinute - slot.startMinute) / 1440) * 100}%` }}
          className={cn('absolute inset-y-0 rounded-sm', tone === 'now' ? 'bg-heat-1' : 'border border-dashed border-primary bg-primary-soft')}
        />
      ))}
    </span>
  );
}

function slotsText(slots: readonly { readonly startMinute: number; readonly endMinute: number }[]): string {
  return slots.length === 0 ? '停机' : slots.map((slot) => `${formatMinuteOfDay(slot.startMinute)}–${formatMinuteOfDay(slot.endMinute)}`).join('、');
}

function Fact({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b border-divider py-3 last:border-b-0">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="text-sm text-foreground">{children}</div>
    </div>
  );
}

export function ExceptionInspectorBody({
  exception,
  range,
  timezone,
  rights,
  onDecide,
}: {
  readonly exception: OperatingException;
  readonly range: EffectiveScheduleRange;
  readonly timezone: string;
  readonly rights: { readonly canApproveOrReject: boolean; readonly canCancel: boolean };
  readonly onDecide: (request: ExceptionDecisionRequest) => void;
}) {
  const isPending = exception.status === 'PENDING_APPROVAL';
  const proposed = exception.kind === 'OVERTIME_COOLING' ? exception.replacementSlots : [];
  const coveredDays: EffectiveScheduleDay[] = range.days.filter(
    (day) => exception.startDate <= day.date && day.date <= exception.endDate,
  );
  const shownDays = coveredDays.slice(0, MAX_PREVIEW_DAYS);
  const dateText = exception.startDate === exception.endDate ? exception.startDate : `${exception.startDate} 至 ${exception.endDate}`;

  return (
    <>
      <div>
        <SheetHeader className="border-b border-divider pb-4">
          <div className="flex items-center gap-2">
            <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', isPending ? 'bg-warning-soft text-warning-text' : 'bg-secondary text-secondary-foreground')}>
              {EXCEPTION_STATUS_LABELS[exception.status]}
            </span>
            <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">{EXCEPTION_KIND_LABELS[exception.kind]}</span>
          </div>
          <SheetTitle className="mt-1 text-base">{exception.title}</SheetTitle>
          <SheetDescription className="tabular-nums">
            {dateText} · {slotsText(proposed)}
          </SheetDescription>
        </SheetHeader>

        <div className="px-4 py-2">
          <Fact label={isPending ? '批准前后' : '这几天的安排'}>
            {shownDays.length === 0 ? (
              <span className="text-muted-foreground">日期不在当前显示的两周内</span>
            ) : (
              <div className="flex flex-col gap-2">
                {shownDays.map((day) => {
                  const now = day.effectiveSlots.map((slot) => ({ startMinute: slot.startMinute, endMinute: slot.endMinute }));
                  return (
                    <div key={day.date} className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">
                        <span className="font-mono">{day.date.slice(5)}</span> {day.label}
                      </span>
                      {isPending ? (
                        <>
                          <span className="flex items-center gap-2 text-xs">
                            <span className="w-12 shrink-0 text-muted-foreground">现在</span>
                            <DayBar slots={now} tone="now" />
                            <span className="w-28 shrink-0 truncate text-right font-mono">{slotsText(now)}</span>
                          </span>
                          <span className="flex items-center gap-2 text-xs">
                            <span className="w-12 shrink-0 text-muted-foreground">批准后</span>
                            <DayBar slots={proposed} tone="after" />
                            <span className="w-28 shrink-0 truncate text-right font-mono">{slotsText(proposed)}</span>
                          </span>
                        </>
                      ) : (
                        <span className="flex items-center gap-2 text-xs">
                          <DayBar slots={now} tone="now" />
                          <span className="w-28 shrink-0 truncate text-right font-mono">{slotsText(now)}</span>
                        </span>
                      )}
                    </div>
                  );
                })}
                {coveredDays.length > shownDays.length ? (
                  <span className="text-xs text-muted-foreground">另有 {coveredDays.length - shownDays.length} 天安排相同</span>
                ) : null}
              </div>
            )}
          </Fact>

          <Fact label={isPending ? '批准后' : '生效期间'}>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-secondary-foreground">
              {EFFECTS[exception.kind].map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Fact>

          <Fact label="申请原因">{exception.reason}</Fact>
          <Fact label="申请人">
            {exception.requestedByDisplay} · {formatTime(exception.createdAt, timezone)}
          </Fact>
          {exception.decidedByDisplay ? (
            <Fact label="处理记录">
              <span>
                {exception.decidedByDisplay}
                {exception.decidedAt ? ` · ${formatTime(exception.decidedAt, timezone)}` : ''}
              </span>
              {exception.decisionNote ? <p className="mt-0.5 text-xs text-muted-foreground">备注：{exception.decisionNote}</p> : null}
            </Fact>
          ) : null}
        </div>
      </div>

      {rights.canApproveOrReject || rights.canCancel ? (
        <SheetFooter className="border-t border-divider p-4 sm:flex-row sm:justify-end">
          {rights.canCancel ? (
            <Button variant="ghost" size="sm" onClick={() => onDecide({ item: exception, decision: 'CANCEL' })}>
              撤回
            </Button>
          ) : null}
          {rights.canApproveOrReject ? (
            <>
              <Button variant="outline" size="sm" onClick={() => onDecide({ item: exception, decision: 'REJECT' })}>
                驳回
              </Button>
              <Button size="sm" onClick={() => onDecide({ item: exception, decision: 'APPROVE' })}>
                审批通过
              </Button>
            </>
          ) : null}
        </SheetFooter>
      ) : null}
    </>
  );
}
