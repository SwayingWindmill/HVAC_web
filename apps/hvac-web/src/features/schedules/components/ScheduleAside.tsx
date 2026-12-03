import type { OperatingException, OperatingSchedule } from '@/api/generated/platformGateway.gen';
import { Panel, PanelCount, PanelHeader, PanelLink } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { EXCEPTION_KIND_LABELS, EXCEPTION_STATUS_LABELS, summarizeWeeklyRule } from '../schedule-model';

/** The weekly rule as a few lines of words: it changes rarely, so it is a card beside the dates, not the main view. */
export function WeeklyRuleCard({
  schedule,
  canManageSchedule,
  onEdit,
}: {
  readonly schedule: OperatingSchedule;
  readonly canManageSchedule: boolean;
  readonly onEdit: () => void;
}) {
  const lines = summarizeWeeklyRule(schedule.slots);
  const temps = [...new Set(schedule.slots.map((slot) => slot.targetSupplyTempC).filter((value): value is number => typeof value === 'number'))];
  return (
    <Panel>
      <PanelHeader
        title="每周规则"
        caption={schedule.revision > 0 ? `第 ${schedule.revision} 版` : undefined}
        action={canManageSchedule ? (
          <Button type="button" variant="link" size="xs" onClick={onEdit} aria-label="编辑每周规则">
            编辑
          </Button>
        ) : undefined}
      />
      <dl className="flex flex-col">
        {lines.map((line) => (
          <div key={line.days} className="flex items-center justify-between gap-3 border-b border-divider px-4 py-2 text-xs">
            <dt className="shrink-0 text-muted-foreground">{line.days}</dt>
            <dd className="min-w-0 truncate text-right font-mono font-medium text-foreground">
              {line.ranges.length > 0 ? line.ranges.join('、') : <span className="font-sans text-muted-foreground">停机</span>}
            </dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 border-b border-divider px-4 py-2 text-xs">
          <dt className="text-muted-foreground">预冷提前 / 停机滞后</dt>
          <dd className="font-mono font-medium">
            {schedule.preCoolLeadMinutes} / {schedule.coastDownLagMinutes} 分钟
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
          <dt className="inline-flex items-center gap-1 text-muted-foreground">
            交接参考供水
            <InfoTip>仅作冷站值班交接参考，平台不会据此自动下发设备启停或设定值指令。</InfoTip>
          </dt>
          <dd className="font-mono font-medium">
            {temps.length === 0 ? '—' : temps.length === 1 ? `${temps[0].toFixed(1)} °C` : '各时段不同'}
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

/**
 * Requests waiting for a decision first, then approved exceptions that have not ended; the full list with filters
 * is the table under the timeline.
 */
export function ExceptionsSummaryCard({
  pending,
  upcoming,
  onInspect,
}: {
  readonly pending: readonly OperatingException[];
  readonly upcoming: readonly OperatingException[];
  readonly onInspect: (exceptionId: string) => void;
}) {
  const limit = 5;
  const items = [...pending, ...upcoming];
  const shown = items.slice(0, limit);
  return (
    <Panel>
      <PanelHeader
        title="运行例外"
        badge={pending.length > 0 ? <PanelCount count={pending.length} tone="urgent" /> : undefined}
        action={<PanelLink to="." search={(prev) => prev} hash="schedule-exceptions" hashScrollIntoView={{ behavior: 'smooth' }}>全部记录</PanelLink>}
      />
      {shown.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">没有待审批或即将生效的运行例外</p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((item) => (
            <li key={item.id} className="border-b border-divider last:border-b-0">
              <button
                type="button"
                onClick={() => onInspect(item.id)}
                className="flex w-full flex-col gap-0.5 px-4 py-2.5 text-left transition-colors duration-100 outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold">{item.title}</span>
                  <span
                    className={cn(
                      'shrink-0 rounded-md px-1.5 text-micro leading-5',
                      item.status === 'PENDING_APPROVAL' ? 'bg-warning-soft text-warning-text' : 'bg-secondary text-secondary-foreground',
                    )}
                  >
                    {EXCEPTION_STATUS_LABELS[item.status]}
                  </span>
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  <span className="font-mono">
                    {item.startDate === item.endDate ? item.startDate.slice(5) : `${item.startDate.slice(5)} 至 ${item.endDate.slice(5)}`}
                  </span>
                  {' · '}
                  {EXCEPTION_KIND_LABELS[item.kind]} · {item.requestedByDisplay}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length > limit ? (
        <p className="border-t border-divider px-4 py-2 text-xs text-muted-foreground">还有 {items.length - limit} 条，见下方运行例外记录</p>
      ) : null}
    </Panel>
  );
}
