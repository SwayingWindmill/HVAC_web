import { useMemo, useState } from 'react';
import { Panel, PanelHeader, PanelLink } from '@/blocks/panel';
import type { SiteAssetModel } from '@/api/generated/platformGateway.gen';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmCommand, type PendingCommand } from '@/features/control/components/CommandConfirmation';
import { controlTargets, type ControlTarget } from '@/features/control/control-model';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  DEMAND_ACTION_LABEL,
  DEMAND_STATUS_LABEL,
  DEMAND_SUPPRESSED_LABEL,
  demandHeadroomKW,
  demandShavingCandidateCitation,
  type DemandShavingAction,
  type DemandShavingEvaluation,
  type DemandShavingStatus,
} from '../load-model';

const STATUS_BADGE_VARIANT: Readonly<Record<DemandShavingStatus, 'outline' | 'success' | 'warning' | 'destructive'>> = {
  DISABLED: 'outline',
  NORMAL: 'success',
  FORECAST_WARNING: 'warning',
  FORECAST_BREACH: 'destructive',
  LIVE_SURGE_IMMINENT: 'destructive',
  INSUFFICIENT_DATA: 'outline',
};

const STATUS_MARKER: Readonly<Record<DemandShavingStatus, string>> = {
  DISABLED: '○',
  NORMAL: '●',
  FORECAST_WARNING: '■',
  FORECAST_BREACH: '▲',
  LIVE_SURGE_IMMINENT: '◆',
  INSUFFICIENT_DATA: '○',
};

const clockOf = (iso: string, timeZone: string) => formatTime(iso, timeZone).slice(-5);

function actionSummary(action: DemandShavingAction, timeZone: string): string {
  if (action.kind === 'STAGGER_CHILLER_START') {
    return action.holdUntil
      ? `近期已有冷机启停波动，建议顺延至 ${clockOf(action.holdUntil, timeZone)} 后再启动下一台`
      : '近期已有冷机启停波动，建议本 15 分钟窗口内暂缓新开冷机';
  }
  if (action.kind === 'DEMAND_SETPOINT_TRIM') {
    const delta = action.setpointDeltaC !== undefined ? `上调 ${formatDecimal(action.setpointDeltaC, 1)} °C` : '适当上调';
    const target = action.targetSupplyTempC !== undefined ? `至 ${formatDecimal(action.targetSupplyTempC, 1)} °C` : '';
    const vfd = action.vfdTrimRecommended ? '（可同步协同降低水泵/风机频率）' : '';
    return `冷冻水供水温度${delta}${target}${vfd}`;
  }
  const name = action.targetAssetName || action.targetAssetCode || '可调冷机';
  return `建议停运 ${name} 以控制当前窗口平均功率`;
}

function buildPendingDemandCommand(
  action: DemandShavingAction,
  targets: readonly ControlTarget[],
  timeZone: string,
  evaluatedAt: string,
  evaluationId?: string,
): PendingCommand | null {
  if (action.kind === 'DEMAND_STAGE_CAP' && action.targetAssetId) {
    const target = targets.find((candidate) => candidate.assetId === action.targetAssetId);
    const stopAction = target?.actions.find((candidate) =>
      candidate.capability === 'STOP' &&
      (!action.suggestedCommandPointId || candidate.pointId === action.suggestedCommandPointId),
    );
    if (!target || !stopAction) return null;
    const candidateCitation = demandShavingCandidateCitation({
      action,
      assetId: target.assetId,
      assetName: target.assetName,
      evaluatedAt,
      evaluationId,
      timeZone,
    });
    return {
      target,
      title: `停运 ${target.assetName} 以削峰限功率？`,
      label: stopAction.label,
      pointId: stopAction.pointId,
      parameters: {},
      requiresCode: true,
      acknowledgement: '我已核实当前冷机负荷与室内温度余量，确认停运该冷机削峰',
      submitLabel: '确认下发',
      ...(candidateCitation ? { candidateCitation } : {}),
      facts: [
        { label: '预计压降功率', value: `${formatDecimal(action.powerReductionKw, 1)} kW` },
        { label: '预估避免月需量费', value: `¥${formatDecimal(action.avoidedMonthlyDemandChargeCny, 0)}` },
      ],
    };
  }
  if (action.kind === 'DEMAND_SETPOINT_TRIM' && action.targetSupplyTempC !== undefined && Number.isFinite(action.targetSupplyTempC)) {
    const targetTemp = action.targetSupplyTempC;
    for (const target of targets) {
      const setting = target.settings.find((candidate) => candidate.capability === 'SET_CHILLED_WATER_TEMPERATURE_SETPOINT');
      if (!setting) continue;
      if (targetTemp < setting.minimum || targetTemp > setting.maximum) continue;
      const candidateCitation = demandShavingCandidateCitation({
        action,
        assetId: target.assetId,
        assetName: target.assetName,
        evaluatedAt,
        evaluationId,
        timeZone,
      });
      return {
        target,
        title: `调整供水温度至 ${formatDecimal(targetTemp, 1)} °C？`,
        label: setting.label,
        pointId: setting.pointId,
        parameters: { [setting.parameterKey]: targetTemp },
        change: { from: null, to: targetTemp, unit: setting.unit },
        acknowledgement: '我已核实当前供水温度与室内舒适余量，确认微调削峰',
        submitLabel: '确认下发',
        ...(candidateCitation ? { candidateCitation } : {}),
        facts: [
          { label: '预计压降功率', value: `${formatDecimal(action.powerReductionKw, 1)} kW` },
          { label: '预估避免月需量费', value: `¥${formatDecimal(action.avoidedMonthlyDemandChargeCny, 0)}` },
          { label: '评估时间', value: clockOf(evaluatedAt, timeZone) },
        ],
      };
    }
  }
  return null;
}

export interface DemandShavingCardProps {
  readonly evaluation: DemandShavingEvaluation;
  readonly assetModel: SiteAssetModel | undefined;
  readonly now: number;
  readonly siteId: string;
  readonly timeZone: string;
  readonly csrfToken?: string;
}

export function DemandShavingCard({
  evaluation,
  assetModel,
  now,
  siteId,
  timeZone,
  csrfToken,
}: DemandShavingCardProps) {
  const [pending, setPending] = useState<PendingCommand | null>(null);
  const targets = useMemo(
    () => (assetModel ? controlTargets(assetModel, new Date(now)) : []),
    [assetModel, now],
  );

  if (evaluation.status === 'DISABLED') {
    return (
      <Panel aria-label="需量削峰驾驶舱">
        <PanelHeader
          title="需量削峰"
          caption="未开启需量控制预警"
          badge={<Badge variant="outline">○ 未启用</Badge>}
          action={<PanelLink to="/energy-analysis/billing" search={{ site: siteId }}>前往计费设置</PanelLink>}
        />
      </Panel>
    );
  }

  const headroom = demandHeadroomKW(evaluation);
  const suppressedText = evaluation.suppressedReason
    ? (DEMAND_SUPPRESSED_LABEL[evaluation.suppressedReason] ?? '当前控制模式暂不支持一键下发')
    : null;
  const visibleAlerts = evaluation.forecastAlerts.slice(0, 4);

  return (
    <>
      <Panel aria-label="需量削峰驾驶舱">
        <PanelHeader
          title="需量削峰"
          caption={`更新于 ${clockOf(evaluation.evaluatedAt, timeZone)} · 上限 ${formatDecimal(evaluation.effectiveCeilingKw, 0)} kW`}
          badge={
            <Badge variant={STATUS_BADGE_VARIANT[evaluation.status]}>
              {STATUS_MARKER[evaluation.status]} {DEMAND_STATUS_LABEL[evaluation.status]}
            </Badge>
          }
          action={<PanelLink to="/energy-analysis/billing" search={{ site: siteId }}>需量策略</PanelLink>}
          wrap
        />

        <dl className="grid grid-cols-2 gap-4 px-5 py-4 text-sm sm:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">本窗口已过均值</dt>
            <dd className="text-metric-md font-semibold tabular-nums">
              {evaluation.elapsedAvgKw !== undefined ? formatDecimal(evaluation.elapsedAvgKw, 1) : '—'}
              {evaluation.elapsedAvgKw !== undefined ? <span className="ml-1 text-xs font-medium text-subtle-foreground">kW</span> : null}
            </dd>
            <dd className="text-xs text-muted-foreground tabular-nums">
              {evaluation.elapsedMinutes !== undefined ? `已统计 ${formatDecimal(evaluation.elapsedMinutes, 1)} 分钟` : '暂无窗口数据'}
            </dd>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">预计窗口结束需量</dt>
            <dd className={cn('text-metric-md font-semibold tabular-nums', headroom !== null && headroom < 0 && 'text-destructive-text')}>
              {evaluation.projectedDemandKw !== undefined ? formatDecimal(evaluation.projectedDemandKw, 1) : '—'}
              {evaluation.projectedDemandKw !== undefined ? <span className="ml-1 text-xs font-medium text-subtle-foreground">kW</span> : null}
            </dd>
            <dd className="text-xs text-muted-foreground tabular-nums">
              {evaluation.livePowerKw !== undefined ? `实时 ${formatDecimal(evaluation.livePowerKw, 1)} kW` : '等待实时功率'}
            </dd>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">距上限余量</dt>
            <dd className={cn('text-metric-md font-semibold tabular-nums', headroom !== null && headroom < 0 ? 'text-destructive-text' : headroom !== null && headroom <= evaluation.effectiveCeilingKw * 0.1 ? 'text-warning-text' : 'text-foreground')}>
              {headroom === null ? '—' : `${headroom >= 0 ? '' : '−'}${formatDecimal(Math.abs(headroom), 1)}`}
              {headroom !== null ? <span className="ml-1 text-xs font-medium text-subtle-foreground">kW</span> : null}
            </dd>
            <dd className="text-xs text-muted-foreground tabular-nums">
              {headroom === null ? '暂无有效余量' : headroom < 0 ? `需削减 ${formatDecimal(evaluation.requiredReductionKw, 1)} kW` : `预警线 ${formatDecimal(evaluation.warningThresholdKw, 0)} kW`}
            </dd>
          </div>

          <div className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">未来 24 小时风险窗</dt>
            <dd className={cn('text-metric-md font-semibold tabular-nums', evaluation.forecastAlerts.length > 0 && 'text-warning-text')}>
              {evaluation.forecastAlerts.length}
              <span className="ml-1 text-xs font-medium text-subtle-foreground">个</span>
            </dd>
            <dd className="text-xs text-muted-foreground tabular-nums">
              {evaluation.marginalDemandRatePerKw > 0 ? `当前需量单价 ¥${formatDecimal(evaluation.marginalDemandRatePerKw, 1)}/kW` : '当前时段不计需量费'}
            </dd>
          </div>
        </dl>

        {visibleAlerts.length > 0 ? (
          <div className="border-t border-divider px-5 py-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">预警与超限预测窗口</p>
            <ul className="flex flex-wrap gap-2">
              {visibleAlerts.map((alert) => {
                const breach = alert.severity === 'FORECAST_BREACH';
                return (
                  <li key={`${alert.forecastFor}-${alert.severity}`}>
                    <Badge variant={breach ? 'destructive' : 'warning'} className="tabular-nums">
                      {breach ? '▲ ' : '■ '}
                      {formatTime(alert.forecastFor, timeZone)} · {formatDecimal(alert.loadKw, 0)} kW
                      {breach && alert.excessKw > 0 ? `（超 ${formatDecimal(alert.excessKw, 0)} kW）` : ''}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {evaluation.actions.length > 0 ? (
          <div className="border-t border-divider px-5 py-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-muted-foreground">削峰处置建议</p>
              {suppressedText ? <span className="text-xs text-warning-text">{suppressedText}</span> : null}
            </div>
            <ul className="flex flex-col gap-2.5">
              {evaluation.actions.map((action, index) => {
                const cmd = !suppressedText && csrfToken ? buildPendingDemandCommand(action, targets, timeZone, evaluation.evaluatedAt, evaluation.id) : null;
                return (
                  <li
                    key={`${action.kind}-${action.targetAssetId ?? index}`}
                    className="flex flex-col gap-2 rounded-lg border border-divider bg-muted/30 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">第 {action.tier} 级</Badge>
                        <span className="text-sm font-medium text-foreground">{DEMAND_ACTION_LABEL[action.kind]}</span>
                        {action.powerReductionKw > 0 ? (
                          <span className="text-xs text-muted-foreground tabular-nums">预计压降 {formatDecimal(action.powerReductionKw, 1)} kW</span>
                        ) : null}
                        {action.avoidedMonthlyDemandChargeCny > 0 ? (
                          <span className="text-xs text-success-text tabular-nums">预估省 ¥{formatDecimal(action.avoidedMonthlyDemandChargeCny, 0)}/月</span>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">{actionSummary(action, timeZone)}</p>
                    </div>
                    {cmd ? (
                      <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => setPending(cmd)}>
                        一键确认下发
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </Panel>

      {csrfToken ? (
        <ConfirmCommand pending={pending} siteId={siteId} csrfToken={csrfToken} onClose={() => setPending(null)} />
      ) : null}
    </>
  );
}
