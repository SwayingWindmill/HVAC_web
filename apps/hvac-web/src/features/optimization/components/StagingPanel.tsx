import { Link } from '@tanstack/react-router';
import { Link2, Lock } from 'lucide-react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SETTLED, type Command } from '@/features/control/command-api';
import { STATUS_PRESENTATION } from '@/features/control/command-presentation';
import type { PendingCommand } from '@/features/control/components/CommandConfirmation';
import type { ControlTarget } from '@/features/control/control-model';
import { MODE_PRESENTATION, type SiteControlMode } from '@/features/control/control-state';
import { formatCompactTime, formatDecimal } from '@/lib/operator-format';
import { formatKW } from '../plant-change-model';
import { KIND_LABEL, type StagingCard, type StagingView } from '../staging-model';

const kwh = (value: number) => formatDecimal(value, 0);

/** The stop recommendation a command was sent for: one still open, or one sent since this evaluation. */
export function stagingCommandFor(item: StagingCard, commands: readonly Command[], evaluatedAt: string | null): Command | undefined {
  return item.pointId && evaluatedAt
    ? commands.find((command) => command.pointId === item.pointId && (!SETTLED.has(command.status) || Date.parse(command.createdAt) >= Date.parse(evaluatedAt)))
    : undefined;
}

function Fact({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <div className="flex items-baseline gap-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function RecommendationRow({ item, target, sent, siteId, timeZone, paused, onConfirm }: {
  readonly item: StagingCard;
  readonly target: ControlTarget | undefined;
  readonly sent: Command | undefined;
  readonly siteId: string;
  readonly timeZone: string;
  readonly paused: boolean;
  readonly onConfirm: (pending: PendingCommand) => void;
}) {
  const wholeUnit = item.kind !== 'IDLE_AUXILIARY_STOP';
  const action = target?.actions.find((candidate) => candidate.pointId === item.pointId);
  const sequence = action?.capability === 'STOP_UNIT_SEQUENCE';
  const confirm = () => {
    if (!target || !action) return;
    onConfirm({
      target,
      title: `停 ${item.assetName}？`,
      label: action.label,
      pointId: action.pointId,
      parameters: {},
      facts: [
        { label: '预计省', value: `${formatKW(item.savingKW)} kW · 本班约 ${kwh(item.shiftKWh)} kWh` },
        ...(item.capacity ? [{ label: '停机后', value: `剩余能力 ${formatKW(item.capacity.remainingKW)} kW，余量 ${item.capacity.headroomPercent}%` }] : []),
        ...(item.idleMinutes !== null ? [{ label: '已空转', value: `${formatDecimal(item.idleMinutes, 0)} 分钟` }] : []),
        ...(item.kind === 'PRE_CLOSE_COAST_STOP' && item.coastMinutes !== null ? [{ label: '余冷滑行', value: `${formatDecimal(item.coastMinutes, 0)} 分钟` }] : []),
        ...(item.kind === 'PRE_CLOSE_COAST_STOP' && item.projectedCloseZoneTempC !== null ? [{ label: '预计打烊室温', value: `${formatDecimal(item.projectedCloseZoneTempC, 1)} °C` }] : []),
        { label: '风险', value: item.requiresSupervisorReview ? '高风险 · 主管批准后下发' : '高风险' },
      ],
      requiresCode: item.requiresTotp,
      acknowledgement: '我已和现场确认可以停',
      submitLabel: '提交停机',
    });
  };
  const approvals = [item.requiresSupervisorReview ? '需主管审批' : '', item.requiresTotp ? '动态口令' : ''].filter(Boolean).join(' · ');
  return (
    <li className="flex flex-col gap-2 border-b border-divider px-4 py-3 last:border-b-0">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <StatusBadge tone={wholeUnit ? 'info' : 'neutral'} label={KIND_LABEL[item.kind]} />
            <h3 className="truncate text-sm font-semibold">停 {item.assetName}</h3>
          </div>
          {item.extrapolated ? <span className="text-xs font-medium text-warning-text">■ 超出近 14 天见过的负荷</span> : null}
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <span className="text-metric-md font-semibold text-success-text tabular-nums">−{formatKW(item.savingKW)}<span className="ml-1 text-xs font-medium tracking-normal text-subtle-foreground">kW</span></span>
          <span className="text-xs text-muted-foreground">本班约 {kwh(item.shiftKWh)} kWh</span>
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="下发前提">
        {item.capacity ? <Fact label="停后余量">{`${item.capacity.headroomPercent}%`}</Fact> : null}
        {item.cop ? <Fact label="冷站能效">{`${formatDecimal(item.cop.before, 1)} → ${formatDecimal(item.cop.after, 1)}`}</Fact> : null}
        {item.idleMinutes !== null ? <Fact label="对应主机已停">{`${formatDecimal(item.idleMinutes, 0)} 分钟`}</Fact> : null}
        {item.kind === 'OFF_HOURS_STOP' ? <Fact label="运行计划">停机时段</Fact> : null}
        {item.kind === 'PRE_CLOSE_COAST_STOP' && item.coastMinutes !== null ? <Fact label="余冷滑行">{`${formatDecimal(item.coastMinutes, 0)} 分钟`}</Fact> : null}
        {item.kind === 'PRE_CLOSE_COAST_STOP' && item.projectedCloseZoneTempC !== null ? <Fact label="预计打烊室温">{`${formatDecimal(item.projectedCloseZoneTempC, 1)} °C`}</Fact> : null}
      </dl>
      {sequence ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Link2 className="size-3" aria-hidden="true" />一键顺序停：主机先停，冷却塔、冷却泵、冷冻泵随后</span>
      ) : item.kind === 'PRE_CLOSE_COAST_STOP' ? (
        <span className="text-xs text-muted-foreground">停机期间保持冷冻水泵继续循环至打烊，利用管网余冷平稳降温</span>
      ) : null}
      {sent ? (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={SETTLED.has(sent.status) ? 'neutral' : 'warning'} label={`已提交 · ${STATUS_PRESENTATION[sent.status].label}`} />
          <span className="font-mono text-xs text-muted-foreground">{formatCompactTime(sent.createdAt, timeZone)}</span>
          <Link to="/operations/control" search={{ site: siteId, inspect: sent.commandId }} className="ml-auto text-xs font-medium text-primary hover:underline">在运行控制查看 ›</Link>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={paused || !action} title={!action ? '没有登记对应的停机控制点' : undefined} onClick={confirm}>确认停机…</Button>
          {approvals ? <span className="text-xs text-muted-foreground">{approvals}</span> : null}
        </div>
      )}
    </li>
  );
}

/** Chillers the plant can do without and pumps or towers still running for a stopped chiller, each confirmed by a person. */
export function StagingPanel({ siteId, timeZone, state, view, evaluatedAt, mode, targets, commands, onConfirm, onRetry }: {
  readonly siteId: string;
  readonly timeZone: string;
  readonly state: 'pending' | 'error' | 'ready';
  readonly view: StagingView | null;
  readonly evaluatedAt: string | null;
  readonly mode: SiteControlMode;
  readonly targets: readonly ControlTarget[];
  readonly commands: readonly Command[];
  readonly onConfirm: (pending: PendingCommand) => void;
  readonly onRetry: () => void;
}) {
  const paused = mode !== 'REMOTE_AUTO';
  const targetsById = new Map(targets.map((target) => [target.assetId, target]));
  return (
    <Panel aria-label="减台与辅机停机">
      <PanelHeader
        title="减台与辅机停机"
        caption={evaluatedAt ? <>评估于 <span className="font-mono">{formatCompactTime(evaluatedAt, timeZone)}</span></> : undefined}
      />
      {paused ? (
        <div role="status" className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-divider bg-warning-soft px-4 py-2.5 text-sm font-medium text-warning-text">
          <span aria-hidden="true">{MODE_PRESENTATION[mode].glyph}</span>
          {MODE_PRESENTATION[mode].label}中，停机建议已暂停
          <Link to="/operations/control" search={{ site: siteId }} className="ml-auto text-xs font-medium text-primary hover:underline">前往运行控制 ›</Link>
        </div>
      ) : null}
      {state === 'pending' ? (
        <div className="flex flex-col gap-3 p-4"><Skeleton className="h-20" /></div>
      ) : state === 'error' ? (
        <div className="flex flex-col items-start gap-2 px-4 py-4">
          <p className="text-sm font-semibold">减台建议暂时无法读取</p>
          <Button variant="outline" size="sm" onClick={onRetry}>重试</Button>
        </div>
      ) : !view ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">这个站点还没有做过减台评估</p>
      ) : (
        <>
          {view.cards.length > 0 ? (
            <ul aria-label="停机建议">
              {view.cards.map((item) => (
                <RecommendationRow
                  key={item.id}
                  item={item}
                  target={targetsById.get(item.assetId)}
                  sent={stagingCommandFor(item, commands, evaluatedAt)}
                  siteId={siteId}
                  timeZone={timeZone}
                  paused={paused}
                  onConfirm={onConfirm}
                />
              ))}
            </ul>
          ) : (
            <div className="flex flex-col gap-0.5 px-4 py-3 text-xs">
              <span className="font-medium text-foreground">现在没有可以停的设备</span>
              {view.stageDownIdle ? <span className="text-muted-foreground">{view.stageDownIdle}</span> : null}
            </div>
          )}
          {view.paused.length > 0 ? (
            <div aria-label="暂停的建议" className="flex flex-col gap-2 border-t border-divider bg-muted px-4 py-3">
              <span className="text-xs font-medium text-secondary-foreground">暂停 {view.paused.length} 条</span>
              {view.paused.map((item) => (
                <div key={item.key} className="flex items-start gap-2 text-sm">
                  {item.controlFix ? <Lock className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <span className="w-3.5 shrink-0 text-center text-muted-foreground" aria-hidden="true">○</span>}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">{item.name}</span>
                    <span className="text-xs text-muted-foreground">{item.why}</span>
                  </span>
                  {item.controlFix ? <Link to="/operations/control" search={{ site: siteId }} className="shrink-0 text-xs font-medium text-primary hover:underline">前往 ›</Link> : null}
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </Panel>
  );
}
