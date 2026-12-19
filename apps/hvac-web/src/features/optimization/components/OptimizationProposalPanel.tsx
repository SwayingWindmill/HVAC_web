import { Link } from '@tanstack/react-router';
import { ArrowRight, ChevronRight, ClipboardList, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AutoControlConfirmationMode } from '@/api/generated/platformGateway.gen';
import type { WorkOrder } from '@/api/work-orders';
import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Command } from '@/features/control/command-api';
import { APPROVAL_LABEL, STATUS_PRESENTATION } from '@/features/control/command-presentation';
import { CommandMark } from '@/features/control/components/CommandMark';
import { type ControlSetting, type ControlTarget } from '@/features/control/control-model';
import { MODE_PRESENTATION, type SiteControlMode } from '@/features/control/control-state';
import { StatusShape } from '@/features/work-orders/components/StatusShape';
import { STATUS_LABELS } from '@/features/work-orders/work-order-presentation';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  changesSupply,
  formatAuxiliaryCapabilityLabel,
  formatAuxiliaryLoopLabel,
  formatAuxiliaryRationale,
  formatAuxiliaryTargetValue,
  formatCelsius as celsius,
  TRIGGER_LABEL,
  type OptimizationAuxiliaryTarget,
  type OptimizationRecommendation,
  type RecommendationRisk,
} from '../optimization-model';

const RISK: Record<RecommendationRisk, { label: string; className: string }> = {
  LOW: { label: '低风险', className: 'bg-success-soft text-success-text' },
  MEDIUM: { label: '中风险', className: 'bg-warning-soft text-warning-text' },
  HIGH: { label: '高风险', className: 'bg-destructive-soft text-destructive-text' },
};

export interface AuxiliaryControlBinding {
  readonly aux: OptimizationAuxiliaryTarget;
  readonly matched: { readonly target: ControlTarget; readonly setting: ControlSetting } | null;
  readonly dispatchedValue: number | null;
  readonly sent: Command | undefined;
}

const SENT_LINK = 'flex items-center gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft';

function Effect({ label, value, unit, info, children }: { readonly label: string; readonly value: string; readonly unit?: string; readonly info?: string; readonly children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">{label}{info ? <InfoTip>{info}</InfoTip> : null}</span>
      <span className="text-metric-md font-semibold tabular-nums">
        {value}{unit ? <span className="ml-1 text-xs font-medium tracking-normal text-subtle-foreground">{unit}</span> : null}
      </span>
      {children ? <span className="text-xs text-muted-foreground">{children}</span> : null}
    </div>
  );
}

function AuxiliaryRow({ binding, siteId, registryState, autoMode, controlBlockedHint, onDispatch }: {
  readonly binding: AuxiliaryControlBinding;
  readonly siteId: string;
  readonly registryState: 'pending' | 'error' | 'ready';
  readonly autoMode: boolean;
  readonly controlBlockedHint: string | undefined;
  readonly onDispatch: (binding: AuxiliaryControlBinding) => void;
}) {
  const { aux, matched, dispatchedValue, sent } = binding;
  const loopLabel = formatAuxiliaryLoopLabel(aux.loopKey);
  const rationale = formatAuxiliaryRationale(aux.rationale);
  const steppedCaption = matched && dispatchedValue !== null
    ? Math.abs(dispatchedValue - aux.targetValue) >= 0.05
      ? `按步长取整为 ${formatAuxiliaryTargetValue(dispatchedValue, matched.setting.unit ?? aux.unit)}`
      : `下发至 ${matched.target.assetName}`
    : null;
  const note = controlBlockedHint ?? steppedCaption;
  return (
    <li className="flex flex-col gap-1.5 border-t border-divider px-4 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="text-sm font-semibold">{loopLabel}</span>
          <span className="text-xs text-muted-foreground">{formatAuxiliaryCapabilityLabel(aux.capability)}</span>
        </span>
        <span className="text-metric-md font-semibold text-primary tabular-nums">{formatAuxiliaryTargetValue(aux.targetValue, aux.unit)}</span>
      </div>
      {rationale ? <p className="text-xs text-muted-foreground">{rationale}</p> : null}
      {registryState === 'pending' ? (
        <Skeleton className="h-8 w-28 rounded-md" />
      ) : registryState === 'error' ? (
        <span className="text-xs text-muted-foreground">站点资产列表暂时无法读取，无法核验控制点</span>
      ) : matched && dispatchedValue !== null ? (
        sent ? (
          <Link to="/operations/control" search={{ site: siteId, inspect: sent.commandId }} className={cn(SENT_LINK, 'text-xs')}>
            <CommandMark status={sent.status} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold text-foreground">已提交 · {STATUS_PRESENTATION[sent.status].label}</span>
              <span className="truncate text-muted-foreground">
                {matched.target.assetName} → {formatAuxiliaryTargetValue(dispatchedValue, matched.setting.unit ?? aux.unit)}
              </span>
            </span>
            <span className="flex shrink-0 items-center font-medium text-primary">查看指令<ChevronRight className="size-3.5" aria-hidden="true" /></span>
          </Link>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" aria-label={`按建议下发${loopLabel}`} disabled={!autoMode} title={controlBlockedHint} onClick={() => onDispatch(binding)}>
              <Send data-icon="inline-start" />
              按建议下发
            </Button>
            {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
          </div>
        )
      ) : (
        <span className="text-xs text-muted-foreground">未登记可写点位</span>
      )}
    </li>
  );
}

/** The supply-temperature recommendation as a card in the right column: what changes, what it saves, how to act on it. */
export function OptimizationProposalPanel({
  recommendation,
  timeZone,
  siteId,
  controlMode,
  setpoint,
  setting,
  confirmationMode,
  registryState,
  workOrdersState,
  sent,
  auxiliaryControls,
  activeWorkOrder,
  canCreateWorkOrder,
  onDispatch,
  onDispatchAuxiliary,
  onCreateWorkOrder,
  onRetryWorkOrders,
}: {
  readonly recommendation: OptimizationRecommendation;
  readonly timeZone: string;
  readonly siteId: string;
  readonly controlMode: SiteControlMode;
  readonly setpoint: number | null;
  readonly setting: ControlSetting | null;
  readonly confirmationMode: AutoControlConfirmationMode;
  readonly registryState: 'pending' | 'error' | 'ready';
  readonly workOrdersState: 'pending' | 'error' | 'ready';
  readonly sent: Command | undefined;
  readonly auxiliaryControls: readonly AuxiliaryControlBinding[];
  readonly activeWorkOrder: WorkOrder | null;
  readonly canCreateWorkOrder: boolean;
  readonly onDispatch: () => void;
  readonly onDispatchAuxiliary: (binding: AuxiliaryControlBinding) => void;
  readonly onCreateWorkOrder: () => void;
  readonly onRetryWorkOrders: () => void;
}) {
  const { baseline, candidate, comfortRange } = recommendation;
  const change = changesSupply(recommendation);
  const risk = RISK[recommendation.risk];
  const share = baseline.dailyEnergyKWh > 0 ? recommendation.saving.energyKWhPerDay / baseline.dailyEnergyKWh : null;
  const autoMode = controlMode === 'REMOTE_AUTO';
  const controlBlockedHint = !autoMode ? `${MODE_PRESENTATION[controlMode].label}中，平台不下发指令` : undefined;
  const executionNote = controlBlockedHint ?? (confirmationMode === 'AUTO_WITH_LEASE'
    ? '自动控制授权生效中，满足实时安全复核后将自动下发并观察'
    : '建议不会自动执行');
  const hasStepOffset = Boolean(setting && setpoint !== null && Math.abs(setpoint - candidate.supplyTempC) >= 0.05);
  const stepNote = hasStepOffset
    ? `观察 ${recommendation.verificationMinutes} 分钟 · ${executionNote}`
    : `下发为 ${celsius(setpoint ?? candidate.supplyTempC)}，观察 ${recommendation.verificationMinutes} 分钟 · ${executionNote}`;

  const action = !change ? null : registryState === 'pending' ? (
    <Skeleton className="h-8 w-32 rounded-md" />
  ) : registryState === 'error' ? (
    <p className="text-xs text-muted-foreground">站点资产列表暂时无法读取，无法核验可执行通道。</p>
  ) : setting !== null ? (
    sent ? (
      <Link to="/operations/control" search={{ site: siteId, inspect: sent.commandId }} className={SENT_LINK}>
        <CommandMark status={sent.status} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold">已提交为控制指令 · {STATUS_PRESENTATION[sent.status].label}</span>
          <span className="truncate text-xs text-muted-foreground">
            {setpoint === null ? '—' : celsius(setpoint)} · <span className="font-mono">{formatTime(sent.createdAt, timeZone).slice(-5)}</span>
            {' · '}{APPROVAL_LABEL[sent.approvalPolicy]}{sent.requiredApprovalCount > 0 ? ` ${sent.approvalCount} / ${sent.requiredApprovalCount}` : ''}
          </span>
        </span>
        <span className="flex shrink-0 items-center text-xs font-medium text-primary">查看<ChevronRight className="size-3.5" aria-hidden="true" /></span>
      </Link>
    ) : (
      <div className="flex flex-col items-start gap-1.5">
        <Button size="sm" disabled={setpoint === null || !autoMode} title={controlBlockedHint} onClick={onDispatch}>
          <Send data-icon="inline-start" />
          按建议下发
        </Button>
        <span className="text-xs leading-relaxed text-pretty text-muted-foreground">{stepNote}</span>
      </div>
    )
  ) : workOrdersState === 'pending' ? (
    <Skeleton className="h-8 w-32 rounded-md" />
  ) : workOrdersState === 'error' ? (
    <div className="flex flex-col items-start gap-1.5 text-xs text-muted-foreground">
      <span>关联工单状态暂时无法读取，为避免重复建单请先重试。</span>
      <Button variant="outline" size="sm" onClick={onRetryWorkOrders}>重试</Button>
    </div>
  ) : activeWorkOrder ? (
    <Link to="/operations/work-center" search={{ site: siteId, inspect: activeWorkOrder.workOrderId }} className={SENT_LINK}>
      <StatusShape status={activeWorkOrder.status} className="size-3" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-semibold">已转为人工调温工单 · {STATUS_LABELS[activeWorkOrder.status]}</span>
        <span className="truncate text-xs text-muted-foreground">
          {activeWorkOrder.title} · <span className="font-mono">{formatTime(activeWorkOrder.createdAt, timeZone).slice(-5)}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-center text-xs font-medium text-primary">查看<ChevronRight className="size-3.5" aria-hidden="true" /></span>
    </Link>
  ) : canCreateWorkOrder ? (
    <div className="flex flex-col items-start gap-1.5">
      <Button size="sm" onClick={onCreateWorkOrder}>
        <ClipboardList data-icon="inline-start" />
        创建人工调温工单
      </Button>
      <span className="text-xs text-muted-foreground">站点未登记可写的供水温度设定点，转为工单由现场调温</span>
    </div>
  ) : (
    <p className="text-xs text-muted-foreground">站点未登记可写的供水温度设定点；当前账号无创建工单权限，需由运维人员现场调温。</p>
  );

  return (
    <Panel aria-label="当前建议">
      <PanelHeader
        title="供水温度调整"
        badge={<span className={cn('rounded-md px-1.5 text-xs leading-5 font-medium', risk.className)}>{risk.label}</span>}
        caption={<>{TRIGGER_LABEL[recommendation.trigger]}于 <span className="font-mono">{formatTime(recommendation.createdAt, timeZone).slice(-5)}</span></>}
      />
      <div className="flex flex-col gap-3 px-4 py-3">
        {change ? (
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <span className="flex items-center gap-2 text-metric-lg font-semibold tabular-nums">
              <span className="text-muted-foreground">{formatDecimal(baseline.supplyTempC, 1)}</span>
              <ArrowRight className="size-4 text-subtle-foreground" aria-label="→" />
              <span className="text-primary">{formatDecimal(candidate.supplyTempC, 1)}</span>
              <span className="text-xs font-medium tracking-normal text-subtle-foreground">°C</span>
            </span>
            {hasStepOffset ? (
              <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground tabular-nums">
                按 {formatDecimal(setting!.step, 1)} °C 步进实际下发 {celsius(setpoint!)}
              </span>
            ) : null}
          </div>
        ) : (
          <span className="text-metric-lg font-semibold tabular-nums">
            保持 {formatDecimal(baseline.supplyTempC, 1)}<span className="ml-1 text-xs font-medium tracking-normal text-subtle-foreground">°C</span>
          </span>
        )}
        <p className="text-xs text-secondary-foreground">
          {change
            ? `预计室内温度 ${celsius(candidate.projectedZoneTempC)}，仍在 ${formatDecimal(comfortRange.minC, 0)}–${formatDecimal(comfortRange.maxC, 0)} °C 舒适范围内，距边界还有 ${celsius(recommendation.comfortMarginC)}。`
            : '在安全与舒适约束内，当前供水温度已是最省电的选择。'}
        </p>
        <section role="region" aria-label="预计效果" className="grid grid-cols-2 gap-3 rounded-lg bg-muted/40 px-3 py-2.5">
          <Effect
            label="预计日节电"
            info={`波动范围按 90% 置信区间估算${share !== null ? `；约占最近一天冷站用电 ${formatDecimal(share * 100, 1)}%` : ''}`}
            value={formatDecimal(recommendation.saving.energyKWhPerDay, 0)}
            unit="kWh"
          >
            ±{formatDecimal(recommendation.uncertainty.energyP90KWh, 0)} kWh
          </Effect>
          <Effect label="预计日节省" info={`按当天峰谷均价折算，不含需量电费；最近一天电费 ¥${formatDecimal(baseline.dailyCost, 0)}`} value={`¥${formatDecimal(recommendation.saving.costPerDay, 0)}`}>
            折合平均 {formatDecimal(recommendation.saving.energyKWhPerDay / 24, 1)} kW
          </Effect>
        </section>
        {action}
      </div>
      {auxiliaryControls.length > 0 ? (
        <section role="region" aria-label="协同变频与风机建议">
          <h3 className="border-t border-divider px-4 pt-3 text-xs font-semibold text-muted-foreground">随调温一起调整</h3>
          <ul>
            {auxiliaryControls.map((binding) => (
              <AuxiliaryRow
                key={`${binding.aux.loopKey}:${binding.aux.capability}`}
                binding={binding}
                siteId={siteId}
                registryState={registryState}
                autoMode={autoMode}
                controlBlockedHint={controlBlockedHint}
                onDispatch={onDispatchAuxiliary}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </Panel>
  );
}
